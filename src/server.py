"""
Runs the CogniWorld simulation continuously in a background thread and
serves its live state over HTTP for the web dashboard to render.

Run with:
    uvicorn server:app --reload --host 0.0.0.0 --port 8000

Then open http://localhost:8000 in a browser.
"""
import sys
import os
import mimetypes
from collections import deque
from uuid import uuid4
import threading
import time

import yaml
import torch
from fastapi import FastAPI, HTTPException, Body
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

sys.path.insert(0, os.path.dirname(__file__))

from population_stats import summarize
from world.biome import World
from genome.agents import Agents
from brain.batched_brain import BatchedBrain
from evolution.loop import reproduce
from migration.pressure import compute_move_cost
from disease.sir import DiseaseModel
from emotion.state import EmotionState
from cognition.goals import select_goals, GOAL_NAMES
from cognition.thoughts import generate_thought
from memory.store import MemoryStore
from god.controls import GodControls

app = FastAPI()

WEB_DIR = os.path.join(os.path.dirname(__file__), "..", "web")
mimetypes.add_type("text/javascript", ".mjs")  # browsers refuse ES modules served with another type
app.mount("/web", StaticFiles(directory=WEB_DIR), name="web")

DISEASE_NAMES = ["susceptible", "infected", "recovered"]

# Single sim thread, so one shared GodControls instance is safe: HTTP
# handlers queue commands from the request thread, sim_loop drains and
# applies them once per tick.
GOD = GodControls()


def terrain_payload(world) -> dict:
    """Static terrain for the 3D viewer: elevation (0..1) and biome id per tile.
    Sent once -- the world's terrain never changes during a run."""
    return {
        "size": int(world.size),
        "elevation": [[round(v, 3) for v in row] for row in world.elevation.cpu().tolist()],
        "biome": world.biome.cpu().tolist(),
    }

STATE_LOCK = threading.Lock()
run_id = None
latest_summary = None
recent_samples = deque(maxlen=120)


@app.get("/insights")
def insights_page():
    return FileResponse(os.path.join(WEB_DIR, "insights.html"))


@app.get("/insights/data")
def insights_data():
    with STATE_LOCK:
        if latest_summary is None:
            raise HTTPException(status_code=503, detail="Waiting for first snapshot")
        return {"run": run_id, "summary": latest_summary, "samples": list(recent_samples),
                "paused": STATE["controls"]["paused"]}


ENVIRONMENT_FIELDS = ("humidity", "cloud", "rain", "soil_moisture", "surface_water", "vegetation", "temperature", "food")
environment_snapshot = None


def publish_environment(step, world):
    global environment_snapshot
    grids = torch.stack([getattr(world, name) for name in ENVIRONMENT_FIELDS])
    # Publish complete, immutable CPU frames. No request handler reads live GPU data.
    data = grids.detach().cpu().numpy().astype("<f4", copy=False)
    layers = {name: grid.tobytes() for name, grid in zip(ENVIRONMENT_FIELDS, data)}
    with STATE_LOCK:
        environment_snapshot = (step, world.size, layers)


@app.get("/environment/{field}")
def get_environment(field: str):
    if field not in ENVIRONMENT_FIELDS:
        raise HTTPException(status_code=404, detail="unknown field")
    with STATE_LOCK:
        snapshot = environment_snapshot
    if snapshot is None:
        raise HTTPException(status_code=503, detail="world is starting")
    step, size, layers = snapshot
    return Response(layers[field], media_type="application/octet-stream", headers={
        "X-World-Step": str(step), "X-World-Size": str(size), "Cache-Control": "no-store"
    })


@app.get("/atlas")
def atlas():
    return FileResponse(os.path.join(WEB_DIR, "atlas.html"))

STATE = {"step": 0, "alive": 0, "agents": [], "biome": None, "terrain": None,
         "disease": {"susceptible": 0, "infected": 0, "recovered": 0},
         "controls": {"paused": False, "speed": 1.0, "queued_commands": 0},
         "events": []}


def load_config(path=None):
    if path is None:
        path = os.path.join(os.path.dirname(__file__), "..", "configs", "default.yaml")
    with open(path) as f:
        return yaml.safe_load(f)


def publish_snapshot(step, agents, world, brain, emotions, disease, decision=None, turnover=0, completed=None):
    """Build and store the /state payload from current tensors. Recomputes
    goals from emotions.values (cheap -- no new sensing needed) so this can
    be called right after a god command too, not just on the normal per-tick
    cadence, and still reflect the right goal for each agent."""
    goals = select_goals(emotions.values)
    alive_idx = agents.alive.nonzero(as_tuple=True)[0]
    energy = agents.energy[alive_idx].cpu().tolist()
    goal_ids = goals[alive_idx].cpu().tolist()
    emo_vals = emotions.values[alive_idx].cpu().tolist()
    infection_ids = agents.infection[alive_idx].cpu().tolist()
    x_coord = agents.pos[alive_idx, 0].cpu().tolist()
    y_coord = agents.pos[alive_idx, 1].cpu().tolist()
    biome_grid = world.biome

    decision_rows = None
    if decision is not None:
        displaced, replaced = decision
        readings = torch.stack((
            brain.last_hidden.abs().mean(dim=1), agents.last_action,
            agents.last_strategy_action, agents.last_food, agents.last_energy_delta,
            displaced, replaced,
        ), dim=1)
        decision_rows = readings[alive_idx].cpu().tolist()

    agent_records = []
    for j, real_idx in enumerate(alive_idx.tolist()):
        bx, by = int(x_coord[j]), int(y_coord[j])
        biome_id = int(biome_grid[by, bx].item())
        agent_records.append({
            "id": real_idx,
            "biome_id": biome_id,
            "x": bx, "y": by,
            "energy": round(energy[j], 1),
            "goal": GOAL_NAMES[goal_ids[j]],
            "emotion": emo_vals[j],
            "thought": generate_thought(goal_ids[j], biome_id),
            "infection": DISEASE_NAMES[int(infection_ids[j])],
        })
        if decision_rows is not None:
            activation, move, strategy, food, delta, moved, replaced = decision_rows[j]
            if not replaced:
                agent_records[-1]["decision"] = {
                    "activation": round(activation, 4),
                    "move": ("north", "south", "east", "west")[int(move)],
                    "moved": bool(moved),
                    "strategy": ("share", "attack", "defend", "wait")[int(strategy)] if brain.n_actions >= 8 else None,
                    "food": round(food, 3), "energy_change": round(delta, 2),
                }

    global latest_summary
    summary = summarize(step if completed is None else completed, agent_records, turnover)
    sample = summary["totals"]
    with STATE_LOCK:
        latest_summary = summary
        if recent_samples and recent_samples[-1]["step"] == sample["step"]:
            recent_samples.pop()
        recent_samples.append(sample)
        STATE["step"] = step
        STATE["alive"] = int(agents.alive.sum().item())
        STATE["agents"] = agent_records
        if decision is not None:
            STATE["network"] = [brain.n_sensors, brain.hidden, brain.n_actions]
        STATE["disease"] = disease.counts(agents)


def sim_loop():
    global run_id, latest_summary
    turnover = 0
    with STATE_LOCK:
        run_id = uuid4().hex
        latest_summary = None
        recent_samples.clear()
    config = load_config()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[sim] using device: {device}")

    torch.manual_seed(config["seed"])

    world = World(config, device)
    agents = Agents(config["n_agents"], config["world_size"], config["start_energy"], device)
    brain = BatchedBrain(
        config["n_agents"], config["n_sensors"], config["brain_hidden"],
        config["n_actions"], device,
    )
    emotions = EmotionState(config["n_agents"], device)
    memory = MemoryStore(config["n_agents"])
    disease = DiseaseModel(config, config["world_size"], device)

    with STATE_LOCK:
        STATE["biome"] = world.biome_name_grid().tolist()
        STATE["terrain"] = terrain_payload(world)

    step = 0
    publish_environment(step, world)
    while step < config["max_steps"]:
        ctl = GOD.snapshot()

        # applied every iteration, even while paused, so a queued kill/spawn/
        # famine/feast takes effect immediately instead of waiting to resume
        god_events = GOD.apply(agents, world, brain, disease, config, device)

        with STATE_LOCK:
            STATE["controls"] = ctl
            if god_events:
                STATE["events"] = (STATE["events"] + god_events)[-20:]

        if ctl["paused"]:
            if god_events:
                # otherwise a kill/spawn/famine/feast while paused wouldn't
                # show up in /state until you resume -- caught by manually
                # exercising every /control/* endpoint against a live server
                publish_snapshot(step, agents, world, brain, emotions, disease, turnover=turnover)
                publish_environment(step, world)
            time.sleep(0.05)
            continue

        world.step()

        sensors = agents.sense(world)
        action_logits = brain.forward(sensors)
        previous_positions = agents.pos
        move_cost = compute_move_cost(agents, config["move_cost"], config)
        ate_food = agents.act(
            action_logits, world, move_cost, config["metabolism_cost"], config["max_energy"], config["food_energy_value"]
        )

        # runs before the death snapshot below so disease deaths get logged too
        if step == config["disease_seed_step"]:
            disease.seed(agents, config["disease_initial_infected"])
        disease.step(agents)

        emotions.update(agents, world, ate_food)
        goals = select_goals(emotions.values)

        newly_dead = (~agents.alive).nonzero(as_tuple=True)[0]
        if len(newly_dead) > 0:
            memory.log_many(newly_dead.tolist(), step, "died")
        ate_idx = ate_food.nonzero(as_tuple=True)[0]
        if len(ate_idx) > 0:
            memory.log_many(ate_idx.tolist()[:50], step, "ate food")  # cap logging cost

        reproduce(agents, brain, config, device)
        turnover += int(agents.alive[newly_dead].sum().item()) if len(newly_dead) else 0
        for i in newly_dead.tolist():
            memory.resize_slot(i)

        # publish a lightweight snapshot every few steps (avoid locking every tick)
        if step % 2 == 0 or step + 1 == config["max_steps"]:
            replaced = torch.zeros_like(agents.alive)
            replaced[newly_dead] = True
            displaced = (agents.pos != previous_positions).any(dim=1)
            publish_snapshot(step, agents, world, brain, emotions, disease, (displaced, replaced), turnover, step + 1)
            publish_environment(step + 1, world)

        step += 1
        time.sleep(max(0.005, 0.03 / ctl["speed"]))  # cap sim rate; speed adjusts it


@app.get("/state")
def get_state():
    with STATE_LOCK:
        return {"step": STATE["step"], "alive": STATE["alive"], "agents": STATE["agents"],
                "disease": STATE["disease"], "controls": STATE["controls"], "events": STATE["events"],
                "network": STATE.get("network")}


# ---- god controls: HTTP handlers only ever queue/set flags. The actual
# tensor work happens once per tick in sim_loop, which is single-threaded --
# see god/controls.py's module docstring for why. ---------------------------

@app.post("/control/pause")
def control_pause(payload: dict = Body(...)):
    GOD.set_paused(bool(payload.get("paused", True)))
    return GOD.snapshot()


@app.post("/control/speed")
def control_speed(payload: dict = Body(...)):
    GOD.set_speed(payload.get("speed", 1.0))
    return GOD.snapshot()


@app.post("/control/kill")
def control_kill(payload: dict = Body(default={})):
    GOD.queue("kill", ids=payload.get("ids"), region=payload.get("region"))
    return GOD.snapshot()


@app.post("/control/spawn")
def control_spawn(payload: dict = Body(default={})):
    GOD.queue("spawn", n=payload.get("n", 1))
    return GOD.snapshot()


@app.post("/control/famine")
def control_famine(payload: dict = Body(default={})):
    GOD.queue("famine", region=payload.get("region"))
    return GOD.snapshot()


@app.post("/control/feast")
def control_feast(payload: dict = Body(default={})):
    GOD.queue("feast", region=payload.get("region"))
    return GOD.snapshot()


@app.post("/control/seed_disease")
def control_seed_disease(payload: dict = Body(default={})):
    GOD.queue("seed_disease", n=payload.get("n", 10))
    return GOD.snapshot()


@app.get("/control/state")
def control_state():
    return GOD.snapshot()


@app.get("/biome")
def get_biome():
    with STATE_LOCK:
        return {"biome": STATE["biome"]}


@app.get("/terrain")
def get_terrain():
    with STATE_LOCK:
        terrain = STATE["terrain"]
    if terrain is None:
        raise HTTPException(status_code=503, detail="world not ready yet")
    return terrain


@app.get("/3d")
def viewer_3d():
    return FileResponse(os.path.join(WEB_DIR, "world3d.html"))


@app.get("/")
def index():
    return FileResponse(os.path.join(os.path.dirname(__file__), "..", "web", "index.html"))


@app.on_event("startup")
def start_background_sim():
    thread = threading.Thread(target=sim_loop, daemon=True)
    thread.start()

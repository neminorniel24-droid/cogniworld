"""Record paired CPU experiments using CogniWorld's own terrain, agents and neural weights."""
from pathlib import Path
import json
import sys

import torch
import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from world.biome import World
from world_rules import engine
from genome.agents import Agents
from brain.batched_brain import BatchedBrain
from evolution.loop import reproduce
from migration.pressure import compute_move_cost

STEPS = 32
INTERVENTION = 9
FIELDS = ('temperature_target', 'temperature', 'surface_water', 'humidity',
          'cloud', 'rain', 'soil_moisture', 'runoff')
# A small field experiment, with the same environmental rules in both arms.
RULES = tuple(engine.RULES[:12])


def numbers(values):
    return [round(v, 5) for v in values.tolist()]


def record(famine):
    torch.set_num_threads(1)
    config = yaml.safe_load((ROOT / 'configs/default.yaml').read_text())
    size, count = 18, 16
    config.update(world_size=size, start_energy=12., n_agents=count)
    torch.manual_seed(config['seed'])
    device = torch.device('cpu')
    world = World(config, device)
    agents = Agents(count, size, config['start_energy'], device)
    brain = BatchedBrain(count, 8, config['brain_hidden'], config['n_actions'], device)
    frames, traces = [], {}
    generation = [0] * count
    births = [0] * count

    def observe(rule):
        def apply(w):
            if famine or step not in (1, 9, 17, 25):
                rule(w)
                return
            before = {k:getattr(w,k).clone() for k in FIELDS}
            rule(w)
            for k, old in before.items():
                new = getattr(w,k)
                if not torch.equal(old,new):
                    traces.setdefault(step,[]).append({
                        'rule': rule.__module__.split('.')[-1], 'field': k,
                        'before': numbers(old.flatten()), 'after': numbers(new.flatten())})
        return apply

    original = engine.RULES
    engine.RULES = [observe(rule) for rule in RULES]
    try:
        for step in range(1, STEPS+1):
            if famine and step == INTERVENTION:
                world.food.zero_()
            world.step()
            inputs = agents.sense(world)
            scores = brain.forward(inputs)
            before = agents.pos.clone()
            active = agents.alive.clone()
            cost = compute_move_cost(agents, config['move_cost'], config)
            agents.act(scores, world, cost, config['metabolism_cost'],
                       config['max_energy'], config['food_energy_value'])
            dead = ~agents.alive.clone()
            people = []
            for i in active.nonzero(as_tuple=True)[0].tolist():
                people.append(dict(id=f'{i}.{generation[i]}', slot=i, born=births[i],
                    origin=before[i].tolist(), pos=agents.pos[i].tolist(),
                    died=bool(dead[i]), energy=round(float(agents.energy[i]),3),
                    food=round(float(agents.last_food[i]),4),
                    sensors=numbers(inputs[i]), hidden=numbers(brain.last_hidden[i]),
                    scores=numbers(scores[i]), move=int(agents.last_action[i])))
            reproduce(agents, brain, config, device)
            for i in (dead & agents.alive).nonzero(as_tuple=True)[0].tolist():
                generation[i]+=1
                births[i]=step
            energy=agents.energy[agents.alive]
            frames.append(dict(step=step, people=people, refills=sum(generation),
                energy=round(float(energy.mean()),3) if len(energy) else None))
    finally:
        engine.RULES=original
    return frames, traces, dict(elevation=world.elevation.tolist(),biome=world.biome.tolist(),
                                 seed=config['seed'], intervention=INTERVENTION)


def main():
    control, traces, terrain = record(False)
    famine, _, _ = record(True)
    assert control[:8]==famine[:8] and control[8:]!=famine[8:]
    data=dict(control=control,famine=famine,terrain=terrain,traces=traces)
    (ROOT/'web/laboratory-replay.json').write_text(json.dumps(data,separators=(',',':'),allow_nan=False))


if __name__=='__main__':
    main()

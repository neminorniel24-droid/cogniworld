"""Population statistics for one published snapshot."""
from collections import Counter
from statistics import fmean

BIOMES = ("Plains", "River", "Mountain", "Desert", "Cave")


def metrics(rows):
    decisions = [row["decision"] for row in rows if row.get("decision") is not None]

    def average(values):
        return round(fmean(values), 5) if values else None

    return {
        "residents": len(rows),
        "decisions": len(decisions),
        "energy": average([row["energy"] for row in rows]),
        "food": average([d["food"] for d in decisions]),
        "energy_change": average([d["energy_change"] for d in decisions]),
        "activation": average([d["activation"] for d in decisions]),
        "moved_pct": average([100 * d["moved"] for d in decisions]),
    }


def summarize(step, rows, turnover):
    groups = {}
    for row in rows:
        index = row["biome_id"]
        label = BIOMES[index] if 0 <= index < len(BIOMES) else "Unknown"
        groups.setdefault(label, []).append(row)
    return {
        "totals": {"step": step, "slots_refilled": turnover, **metrics(rows)},
        "habitats": {name: metrics(group) for name, group in sorted(groups.items())},
        "goals": dict(Counter(row["goal"] for row in rows)),
        "strategies": dict(Counter(row["decision"]["strategy"] for row in rows
                                  if row.get("decision") and row["decision"].get("strategy"))),
    }

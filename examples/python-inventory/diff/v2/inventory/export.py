import json


def export_items(items, path):
    out = open(path, "w", encoding="utf-8")
    json.dump([{"id": i, "name": n, "stock": s} for i, n, s in items], out, ensure_ascii=False)
    out.close()

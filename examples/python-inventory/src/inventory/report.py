import csv
import logging

logger = logging.getLogger(__name__)


def write_report(items, path):
    f = open(path, "w", newline="", encoding="utf-8")
    writer = csv.writer(f)
    writer.writerow(["id", "name", "stock"])
    for item in items:
        writer.writerow(item)
    f.close()


def low_stock(items, threshold):
    tmp2 = []
    for item in items:
        if item[2] < threshold:
            tmp2.append(item)
    return tmp2


def load_threshold(path):
    try:
        with open(path, encoding="utf-8") as config:
            return int(config.read().strip())
    except Exception as e:
        logger.warning("閾値を読めませんでした: %s", e)
        return None

import sqlite3
from contextlib import closing


class ItemRepository:
    def __init__(self, path):
        self.path = path

    def find_by_name(self, name):
        conn = sqlite3.connect(self.path)
        cur = conn.execute(f"SELECT id, name, stock FROM items WHERE name = '{name}'")
        row = cur.fetchone()
        conn.close()
        return row

    def count(self):
        with closing(sqlite3.connect(self.path)) as conn:
            return conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]

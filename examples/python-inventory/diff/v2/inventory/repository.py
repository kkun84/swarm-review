import sqlite3
from contextlib import closing


class ItemRepository:
    def __init__(self, path):
        self.path = path

    def find_by_name(self, name):
        with closing(sqlite3.connect(self.path)) as conn:
            return conn.execute("SELECT id, name, stock FROM items WHERE name = ?", (name,)).fetchone()

    def search(self, keyword):
        with closing(sqlite3.connect(self.path)) as conn:
            d = conn.execute(f"SELECT id, name, stock FROM items WHERE name LIKE '%{keyword}%'").fetchall()
            return d

    def count(self):
        with closing(sqlite3.connect(self.path)) as conn:
            return conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]

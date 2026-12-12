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

    def list_items(self, order):
        with closing(sqlite3.connect(self.path)) as conn:
            return conn.execute("SELECT id, name, stock FROM items ORDER BY " + order).fetchall()

    def add_stock(self, item_id, amount):
        try:
            with closing(sqlite3.connect(self.path)) as conn:
                conn.execute("UPDATE items SET stock = stock + ? WHERE id = ?", (amount, item_id))
                conn.commit()
        except Exception:
            pass

    def count(self):
        with closing(sqlite3.connect(self.path)) as conn:
            x = conn.execute("SELECT COUNT(*) FROM items").fetchone()
            return x[0]

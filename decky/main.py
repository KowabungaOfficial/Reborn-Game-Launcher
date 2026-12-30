"""The plugin's side that talks to Reborn Game Launcher.

The launcher opens a socket in ~/.local/share/reborn-game-launcher that only the person's own programs can reach.
Every line on it is one JSON object. While the launcher is closed, state.json next to it says what it said last.
"""
import asyncio
import base64
import json
import os
import re
import time

import decky

HOME = os.path.join(decky.DECKY_USER_HOME, ".local", "share", "reborn-game-launcher")
SOCKET = os.path.join(HOME, "link.sock")
SETTINGS = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json")


def read(file):
    try:
        with open(file, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


class Plugin:
    # The side menu can ask before _main had its turn.
    last = None
    writer = None
    task = None
    number = 0

    def __init__(self):
        self.open = {}

    async def _main(self):
        self.task = asyncio.get_running_loop().create_task(self.listen())

    async def _unload(self):
        if self.task:
            self.task.cancel()
        if self.writer:
            self.writer.close()

    async def _uninstall(self):
        pass

    async def listen(self):
        """Holds the line, and opens it again whenever the launcher starts."""
        while True:
            try:
                reader, self.writer = await asyncio.open_unix_connection(SOCKET, limit=8 * 1024 * 1024)
                while line := await reader.readline():
                    await self.heard(json.loads(line))
            except (OSError, ValueError, asyncio.LimitOverrunError):
                pass
            except asyncio.CancelledError:
                raise
            except Exception:
                decky.logger.exception("The line to the launcher broke")
            was, self.writer = self.writer, None
            if was:
                was.close()
                for f in self.open.values():
                    if not f.done():
                        f.set_exception(RuntimeError("The launcher was closed."))
                self.open.clear()
                if self.last:
                    self.last = {**self.last, "running": False, "now": None, "downloads": [], "invites": []}
                    await decky.emit("state", self.last)
            await asyncio.sleep(2)

    async def heard(self, m):
        if "state" in m:
            self.last = m["state"]
            await decky.emit("state", self.last)
        elif "chat" in m:
            await decky.emit("chat", m["chat"])
        elif "note" in m:
            if (read(SETTINGS) or {}).get("notes", True):
                await decky.emit("note", m["note"])
        elif m.get("id") in self.open:
            f = self.open.pop(m["id"])
            if not f.done():
                if m.get("ok"):
                    f.set_result(m.get("value"))
                else:
                    f.set_exception(RuntimeError(m.get("error") or "It didn’t work."))

    # ---------------------------------------------------------------- what the side menu asks for

    async def state(self):
        """None: the launcher has never been open since the plugin is here."""
        return self.last if self.writer and self.last else (lambda s: {**s, "running": False} if s else None)(read(os.path.join(HOME, "state.json")))

    async def act(self, what, args):
        if not self.writer:
            raise RuntimeError("The launcher isn’t open.")
        self.number += 1
        n, f = self.number, asyncio.get_running_loop().create_future()
        self.open[n] = f
        self.writer.write((json.dumps({"id": n, "do": what, "args": args}) + "\n").encode())
        await self.writer.drain()
        try:
            return await asyncio.wait_for(f, 30)
        except asyncio.TimeoutError:
            raise RuntimeError("The launcher doesn’t answer.") from None
        finally:
            self.open.pop(n, None)

    async def wish(self, game):
        """The launcher is closed: it starts with this game when it opens."""
        with open(os.path.join(HOME, "wish.json"), "w", encoding="utf-8") as f:
            json.dump({"play": game, "at": int(time.time() * 1000)}, f)

    async def art(self, name):
        if not re.fullmatch(r"[\w-]+\.jpg", name or ""):
            return None
        try:
            with open(os.path.join(HOME, "art", name), "rb") as f:
                return base64.b64encode(f.read()).decode()
        except OSError:
            return None

    async def notes(self, on=None):
        """Messages over games: whether they are on, or turns them on or off."""
        s = read(SETTINGS) or {}
        if on is not None:
            s["notes"] = bool(on)
            os.makedirs(os.path.dirname(SETTINGS), exist_ok=True)
            with open(SETTINGS, "w", encoding="utf-8") as f:
                json.dump(s, f)
        return s.get("notes", True)

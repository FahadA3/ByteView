import threading
import webbrowser
from pathlib import Path
from flask import Flask, send_from_directory

PAGES = Path(__file__).parent / "app" / "templates"   # folder containing login.html

app = Flask(__name__)

@app.route("/")
def login():
    return send_from_directory(PAGES, "login.html")

@app.route("/<path:filename>")
def assets(filename):                                 # CSS/JS/images next to login.html
    return send_from_directory(PAGES, filename)

if __name__ == "__main__":
    threading.Timer(1, lambda: webbrowser.open("http://127.0.0.1:5000/")).start()
    app.run(host="127.0.0.1", port=5000)
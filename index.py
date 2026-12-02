# Vercel entrypoint: Vercel's Flask runtime looks for a module-level `app`
# in index.py. Locally, keep using `python run.py`.
from app import create_app

app = create_app()

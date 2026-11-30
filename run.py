import os

from app import create_app

app = create_app()

if __name__ == '__main__':
    # Local only, and the debugger only when FLASK_DEBUG=1 is set explicitly.
    debug = os.environ.get('FLASK_DEBUG') == '1'
    app.run(host='127.0.0.1', port=5000, debug=debug)

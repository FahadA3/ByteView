"""Uptime check for NFR-R1 (at least 95% uptime during clinic hours).

Leave it running during the day; it checks the site every minute and, when
you stop it (Ctrl+C) or the time is up, prints the uptime and whether it met 95%.

    python tests/uptime_check.py https://your-site.vercel.app
    python tests/uptime_check.py https://your-site.vercel.app --hours 8 --every 60 --log uptime.csv

A check counts as "up" when the login page and the sign-in settings both
answer correctly within 5 seconds. Uses only the Python standard library.
"""
import argparse
import csv
import time
import urllib.error
import urllib.request
from datetime import datetime

TARGET = 95.0


def is_up(base):
    start = time.perf_counter()
    try:
        for path, must_contain in (('/', b'Sign in'), ('/auth/config', b'supabase_url')):
            with urllib.request.urlopen(base + path, timeout=5) as res:
                if res.status != 200 or must_contain not in res.read():
                    return False, time.perf_counter() - start, f'{path} answered wrongly'
        return True, time.perf_counter() - start, ''
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return False, time.perf_counter() - start, str(e)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('url')
    parser.add_argument('--hours', type=float, default=8, help='how long to watch (default 8)')
    parser.add_argument('--every', type=int, default=60, help='seconds between checks (default 60)')
    parser.add_argument('--log', help='also save every check to this CSV file')
    args = parser.parse_args()
    base = args.url.rstrip('/')
    end = time.time() + args.hours * 3600
    up = total = 0
    writer = csv.writer(open(args.log, 'a', newline='')) if args.log else None

    print(f'Checking {base} every {args.every}s for {args.hours}h. Ctrl+C to stop early.')
    try:
        while time.time() < end:
            ok, seconds, problem = is_up(base)
            total += 1
            up += ok
            stamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
            print(f'{stamp}  {"UP  " if ok else "DOWN"}  {seconds:.2f}s  {problem}', flush=True)
            if writer:
                writer.writerow([stamp, 'up' if ok else 'down', f'{seconds:.3f}', problem])
            time.sleep(max(0, min(args.every, end - time.time())))
    except KeyboardInterrupt:
        pass

    if total:
        pct = 100 * up / total
        verdict = 'meets' if pct >= TARGET else 'MISSES'
        print(f'\nUptime {pct:.1f}% ({up}/{total} checks): {verdict} the {TARGET:.0f}% target (NFR-R1).')
        raise SystemExit(0 if pct >= TARGET else 1)


if __name__ == '__main__':
    main()

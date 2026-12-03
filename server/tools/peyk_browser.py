"""Temporary Chromium context for a run_command invocation."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


@contextmanager
def browser():
    """Use as: with browser() as context: page = context.new_page()."""
    profiles = Path('/work/.browser-profiles')
    profiles.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='chromium-', dir=profiles) as profile:
        with sync_playwright() as playwright:
            context = playwright.chromium.launch_persistent_context(
                user_data_dir=profile,
                executable_path='/usr/bin/chromium',
                headless=True,
                args=['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
            )
            try:
                yield context
            finally:
                context.close()

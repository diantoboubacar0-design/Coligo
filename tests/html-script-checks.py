import os
import subprocess
import sys
import tempfile
from html.parser import HTMLParser

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
errors = []
checked = 0

class InlineScripts(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.current = None
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() != 'script':
            return
        attrs = dict(attrs)
        if attrs.get('src'):
            return
        kind = (attrs.get('type') or '').lower().strip()
        if kind not in ('', 'text/javascript', 'application/javascript', 'module'):
            return
        self.current = []

    def handle_data(self, data):
        if self.current is not None:
            self.current.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == 'script' and self.current is not None:
            source = ''.join(self.current)
            if source.strip():
                self.scripts.append(source)
            self.current = None

for base, dirs, files in os.walk(ROOT):
    dirs[:] = [d for d in dirs if d not in {'.git', 'node_modules', '.supabase'}]
    for filename in files:
        if not filename.lower().endswith('.html'):
            continue
        path = os.path.join(base, filename)
        rel = os.path.relpath(path, ROOT)
        parser = InlineScripts()
        try:
            with open(path, 'r', encoding='utf-8', errors='replace') as f:
                parser.feed(f.read())
        except Exception as exc:
            errors.append(f'{rel}: HTML parse failed: {exc}')
            continue
        for index, source in enumerate(parser.scripts, start=1):
            checked += 1
            tmp_path = None
            try:
                with tempfile.NamedTemporaryFile('w', suffix='.mjs', encoding='utf-8', delete=False) as tmp:
                    tmp.write(source)
                    tmp_path = tmp.name
                result = subprocess.run(['node', '--check', tmp_path], capture_output=True, text=True)
                if result.returncode:
                    detail = (result.stderr or result.stdout).strip()
                    errors.append(f'{rel} inline script #{index}: {detail}')
            finally:
                if tmp_path and os.path.exists(tmp_path):
                    os.unlink(tmp_path)

print('HTML INLINE SCRIPT CHECKS')
print('checked=', checked)
print('errors=', len(errors))
for error in errors:
    print('ERROR:', error)
sys.exit(1 if errors else 0)

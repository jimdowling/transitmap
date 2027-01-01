"""Put the finished tiles in one archive: pack.py <tiles folder> <stockholm.zip>

The tiles are compressed already, so they are stored as they are and the app sends them unread."""
import sys
import zipfile
from pathlib import Path

source, target = Path(sys.argv[1]), Path(sys.argv[2])
files = sorted(source.rglob('*.gz'))
if not (source / 'meta.json.gz').is_file():
    raise SystemExit(f'No finished tiles in {source}')
part = target.with_suffix('.part')
with zipfile.ZipFile(part, 'w', zipfile.ZIP_STORED) as z:
    for path in files:
        z.write(path, path.relative_to(source).as_posix())
part.replace(target)
print(len(files), 'tiles', round(target.stat().st_size / 1e6, 1), 'MB')

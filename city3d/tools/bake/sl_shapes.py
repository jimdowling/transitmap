"""Cut the national timetable to SL's routes, trips and shapes, keyed by mode and line as the live feed names them."""
import io, sys, zipfile
import polars as pl

src, out = sys.argv[1:3]
z = zipfile.ZipFile(src)
print({i.filename: i.file_size // 1000000 for i in z.infolist()}, flush=True)
if 'shapes.txt' not in z.namelist():
    raise SystemExit('the timetable holds no shapes.txt')


def table(name, **kw):
    with z.open(name + '.txt') as f:
        return pl.read_csv(f, infer_schema=False, **kw)


def mode(t):
    t = int(t)
    if t == 1 or 400 <= t < 500: return 'metro'
    if t == 2 or 100 <= t < 200: return 'train'
    if t == 0 or 900 <= t < 1000: return 'tram'
    if t == 4 or 1000 <= t < 1100: return 'ferry'
    return 'bus'


agencies = table('agency').filter(pl.col('agency_name').str.contains('(?i)storstockholms lokaltrafik|^SL$|^SL '))
routes = table('routes')
sl = pl.col('agency_id').is_in(agencies['agency_id'].to_list())
if 'route_long_name' in routes.columns:
    sl |= pl.col('route_long_name') == 'SL'
routes = routes.filter(sl).with_columns(pl.col('route_type').map_elements(mode, return_dtype=pl.String).alias('mode'))
print(routes.group_by('mode').len().sort('mode'), flush=True)
routes = routes.with_columns((pl.col('mode') + '-' + pl.col('route_short_name')).alias('key'))
trips = table('trips')
print('trip columns', trips.columns, flush=True)
trips = trips.join(routes.select('route_id', 'key', 'mode'), on='route_id')
if 'direction_id' not in trips.columns:
    trips = trips.with_columns(pl.lit('').alias('direction_id'))
print('SL trips', trips.height, 'with a shape', trips.filter(pl.col('shape_id').fill_null('') != '').height, flush=True)
print(trips.group_by('mode').agg(pl.len(), pl.col('key').n_unique().alias('lines'), pl.col('shape_id').n_unique().alias('shapes')).sort('mode'), flush=True)
# 2.5 GB unpacked: read in blocks from the archive, never written to disk
wanted = trips['shape_id'].drop_nulls().unique().to_list()
kept = []
with z.open('shapes.txt') as f:
    header = f.readline()
    rest = b''
    while True:
        block = f.read(64 * 1024 * 1024)
        data = rest + block
        if block:
            cut = data.rfind(b'\n') + 1
            data, rest = data[:cut], data[cut:]
        if data:
            kept.append(pl.read_csv(header + data, infer_schema=False).select('shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence').filter(pl.col('shape_id').is_in(wanted)))
        if not block:
            break
shapes = pl.concat(kept)
print('shape points', shapes.height, 'shapes', shapes['shape_id'].n_unique(), flush=True)
files = {
    'routes.txt': routes.unique('key').select(pl.col('key').alias('route_id'), pl.col('key').alias('route_short_name'),
                                            pl.col('route_short_name').alias('route_long_name'), 'route_type', pl.lit('').alias('route_color')),
    'trips.txt': trips.select(pl.col('key').alias('route_id'), 'trip_id', 'shape_id', 'direction_id', 'trip_headsign'),
    'shapes.txt': shapes,
}
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as w:
    for name, frame in files.items():
        buf = io.BytesIO(); frame.write_csv(buf); w.writestr(name, buf.getvalue())
print('written', out, flush=True)

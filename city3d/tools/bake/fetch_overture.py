"""Clip one Overture Maps release (buildings, water) to the city's bounds.

The window comes from geo.py, the same frame the bake uses, and the result is checked against it: a clip
that misses the frame once produced a bake with no buildings and no error.

OVERTURE_RELEASE pins the release (2026-11-18.0). Without it, the newest release is used and a later
bake will not match. Extensions install from https://extensions.duckdb.org, never the default http host."""
import os, sys, re, urllib.request, duckdb
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import S, W, N, E
from duckext import install_https
out = sys.argv[1]
rel = os.environ.get('OVERTURE_RELEASE', '').strip()
if rel:
    print('overture release', rel, '(pinned)', flush=True)
else:
    x = urllib.request.urlopen('https://overturemaps-us-west-2.s3.amazonaws.com/?list-type=2&prefix=release/&delimiter=/', timeout=60).read().decode()
    rel = sorted(re.findall(r'<Prefix>release/([0-9][^/]+)/</Prefix>', x))[-1]
    print('overture release', rel, '(unpinned; set OVERTURE_RELEASE so a rebake matches)', flush=True)
c = duckdb.connect()
install_https(c, 'spatial', 'httpfs')
c.execute("set s3_region='us-west-2'")
bb = f'bbox.xmin<{E + 0.01} and bbox.xmax>{W - 0.01} and bbox.ymin<{N + 0.01} and bbox.ymax>{S - 0.01}'
p = f's3://overturemaps-us-west-2/release/{rel}'
c.execute(f"copy (select id,height,num_floors,min_height,roof_shape,roof_height,ST_AsWKB(geometry) wkb,names.primary as name,subtype,class,has_parts,sources[1].dataset as ds from read_parquet('{p}/theme=buildings/type=building/*') where {bb}) to '{out}/building.parquet' (format parquet)")
c.execute(f"copy (select id,subtype,class,names.primary as name,is_salt,ST_AsWKB(geometry) wkb from read_parquet('{p}/theme=base/type=water/*') where {bb} and ST_GeometryType(geometry) in ('POLYGON','MULTIPOLYGON')) to '{out}/water.parquet' (format parquet)")
print('overture clipped ok', flush=True)

# Verify the clip actually covers the frame. A window mismatch here is silent downstream: the buildings
# land tens of km outside the tile grid, every tile finds none, and the bake still "succeeds".
lo, hi, slo, shi = c.execute(
    f"select min(ST_XMin(g)), max(ST_XMax(g)), min(ST_YMin(g)), max(ST_YMax(g)) "
    f"from (select ST_GeomFromWKB(wkb) g from '{out}/building.parquet')").fetchone()
print(f'clip extent lon {lo:.3f}..{hi:.3f} lat {slo:.3f}..{shi:.3f}; frame {W}..{E} {S}..{N}', flush=True)
n = c.execute(f"select count(*) from '{out}/building.parquet'").fetchone()[0]
assert n > 300, f'overture clip has only {n} buildings'
# Every clipped building must fall inside the frame. A clip of some other place fails here: its
# buildings sit outside and the bake would silently draw nothing.
assert lo >= W - 0.02 and hi <= E + 0.02 and slo >= S - 0.02 and shi <= N + 0.02, \
    f'clip is not inside the bake frame: clip {lo:.3f}..{hi:.3f} / {slo:.3f}..{shi:.3f} vs frame {W}..{E} / {S}..{N}'
print(f'{n} buildings inside the frame', flush=True)

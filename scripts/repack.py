#!/usr/bin/env python3
"""把 electron-builder 输出目录重新打包为标准 ZIP（tar -a 在本环境不生成 ZIP）。"""
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
with open(os.path.join(ROOT, 'package.json'), encoding='utf-8') as f:
    VERSION = json.load(f)['version']

TARGETS = [
    ('win-x64-unpacked/win-unpacked', f'MPC-Q-{VERSION}-win-x64.zip'),
    ('win-ia32-unpacked/win-ia32-unpacked', f'MPC-Q-{VERSION}-win-x86.zip'),
]


def pack(src, dst):
    src = os.path.join(DIST, *src.split('/'))
    dst = os.path.join(DIST, dst)
    if not os.path.isdir(src):
        raise FileNotFoundError(src)
    tmp = dst + '.tmp'
    count = 0
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as z:
        for base, _dirs, files in os.walk(src):
            for name in files:
                full = os.path.join(base, name)
                rel = os.path.relpath(full, src).replace(os.sep, '/')
                z.write(full, rel)
                count += 1
                if count % 200 == 0:
                    print(f'  {count} files...', flush=True)
        # ia32 版 mpv 依赖 libcurl.dll。某些环境解压时可能漏掉该文件，
        # 直接从官方 mpv zip 中以字节方式补进包内（不在磁盘落盘）。
        if 'win-ia32' in src and not os.path.isfile(os.path.join(src, 'resources', 'mpv', 'libcurl.dll')):
            vendor_zip = os.path.join(ROOT, 'vendor', 'mpv', 'ia32',
                                      'mpv-v0.42.0-i686-w64-mingw32.zip')
            if os.path.isfile(vendor_zip):
                with zipfile.ZipFile(vendor_zip) as v:
                    if 'libcurl.dll' in v.namelist():
                        z.writestr('resources/mpv/libcurl.dll', v.read('libcurl.dll'))
                        count += 1
                        print('  + resources/mpv/libcurl.dll', flush=True)
    os.replace(tmp, dst)
    # 校验
    with zipfile.ZipFile(dst) as z:
        bad = z.testzip()
        if bad:
            raise RuntimeError(f'zip corrupt: {bad}')
    print(f'[OK] {dst} ({count} files)')


if __name__ == '__main__':
    targets = TARGETS
    if len(sys.argv) > 1:
        targets = [t for t in TARGETS if sys.argv[1] in t[0]]
    for src, dst in targets:
        pack(src, dst)

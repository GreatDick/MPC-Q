#!/usr/bin/env python3
"""Ensure both Win32 koffi native modules (x64 + ia32) exist in node_modules.

npm skips platform-specific optional dependencies of the *other* architecture,
so a source checkout installed on x64 would otherwise ship an x86 build with a
64-bit koffi.node (startup error dialog). This script fetches the missing
prebuilt package with `npm pack` and unpacks it into node_modules.
"""
import os
import shutil
import subprocess
import sys
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION = "3.4.0"
TARGETS = [("x64", "win32_x64"), ("ia32", "win32_ia32")]
TMP = os.path.join(ROOT, "dist", ".ffi-pack")
os.makedirs(TMP, exist_ok=True)


def prepare(arch: str, dirname: str) -> None:
    pkg = os.path.join(ROOT, "node_modules", "@koromix", f"koffi-win32-{arch}")
    node = os.path.join(pkg, dirname, "koffi.node")
    if os.path.isfile(node):
        print(f"[ffi] {arch}: ok ({node})")
        return

    name = f"koromix-koffi-win32-{arch}"
    tgz = os.path.join(TMP, f"{name}-{VERSION}.tgz")
    if not os.path.isfile(tgz):
        print(f"[ffi] {arch}: downloading {name}@{VERSION}")
        proc = subprocess.run(
            ["npm", "pack", f"{name}@{VERSION}", "--pack-destination", TMP],
            cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"),
        )
        if proc.returncode != 0 or not os.path.isfile(tgz):
            raise RuntimeError(f"npm pack failed: {proc.stderr.strip() or proc.stdout.strip()}")

    extract = os.path.join(TMP, f"extract-{arch}")
    shutil.rmtree(extract, ignore_errors=True)
    with tarfile.open(tgz, "r:gz") as tar:
        try:
            tar.extractall(extract, filter="data")
        except TypeError:  # Python < 3.12
            tar.extractall(extract)
    src = os.path.join(extract, "package")
    if not os.path.isfile(os.path.join(src, dirname, "koffi.node")):
        raise RuntimeError(f"package {name} has no {dirname}/koffi.node")
    if os.path.isdir(pkg):
        shutil.rmtree(pkg)
    shutil.copytree(src, pkg)
    print(f"[ffi] {arch}: installed ({node})")


if __name__ == "__main__":
    for a, d in TARGETS:
        prepare(a, d)

#!/usr/bin/env bash
# Repackages the veeria .deb as an Arch Linux package without makepkg (CI has no Arch).
# Usage: packaging/arch/repack.sh <veeria.deb> <out.pkg.tar.zst>
# Needs: ar, bsdtar (libarchive-tools), zstd. Metadata mirrors packaging/arch/PKGBUILD.
set -euo pipefail
deb=$(realpath "$1")
out=$(realpath -m "$2")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
here=$(cd "$(dirname "$0")" && pwd)
pkgver=$(sed -n 's/^pkgver=//p' "$here/PKGBUILD")
pkgrel=$(sed -n 's/^pkgrel=//p' "$here/PKGBUILD")

(cd "$work" && ar x "$deb")
mkdir "$work/pkg"
bsdtar -xf "$work"/data.tar.* -C "$work/pkg"
cd "$work/pkg"
size=$(du -sb --apparent-size . | cut -f1)
{
  echo "# Generated from $(basename "$deb")"
  echo "pkgname = veeria-bin"
  echo "pkgbase = veeria-bin"
  echo "xdata = pkgtype=pkg"
  echo "pkgver = $pkgver-$pkgrel"
  echo "pkgdesc = A second pair of eyes for your code (AI coding IDE)"
  echo "url = https://github.com/Pranshu640/veeria"
  echo "builddate = $(date +%s)"
  echo "packager = Pranshu640"
  echo "size = $size"
  echo "arch = x86_64"
  echo "license = custom"
  echo "provides = veeria"
  for c in veeria opencode opencode-bin; do echo "conflicts = $c"; done
  for d in webkit2gtk-4.1 gtk3 libsoup3 glib2 cairo gdk-pixbuf2 dbus gcc-libs glibc; do echo "depend = $d"; done
  echo "optdepend = git: source control panel"
} > .PKGINFO
# Same file list and order makepkg uses: metadata first, then the payload.
files=(.PKGINFO $(find . -mindepth 1 -maxdepth 1 ! -name '.PKGINFO' ! -name '.MTREE' -printf '%P\n' | sort))
LANG=C bsdtar -czf .MTREE --format=mtree --uid 0 --gid 0 --uname root --gname root \
  --options '!all,use-set,type,uid,gid,mode,time,size,md5,sha256,link' "${files[@]}"
LANG=C bsdtar -cf - --uid 0 --gid 0 --uname root --gname root .MTREE "${files[@]}" | zstd -19 -T0 -q -o "$out" -f
echo "wrote $out"

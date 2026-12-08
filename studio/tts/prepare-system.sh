#!/bin/sh
set -eu
mkdir -p /models/os-download /models/os-lists/partial /models/os-cache/archives/partial
apt-get -o Dir::State::lists=/models/os-lists -o Dir::Cache=/models/os-cache update
cd /models/os-download
apt-get -o Dir::State::lists=/models/os-lists -o Dir::Cache=/models/os-cache download libgomp1
for package in ./*.deb; do
    dpkg-deb -x "$package" /models/os
done

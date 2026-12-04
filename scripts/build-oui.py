#!/usr/bin/env python3
"""Turn the IEEE OUI list (oui-data npm package, index.json) into public/oui.txt.

Format: one vendor per line, "Vendor name<TAB>OUI,OUI,..." with OUIs as 6 hex chars.
"""
import json, sys
from collections import defaultdict

src, dst = sys.argv[1], sys.argv[2]
data = json.load(open(src, encoding="utf-8"))
by_vendor = defaultdict(list)
for oui, text in data.items():
    name = " ".join(text.split("\n")[0].split()).replace("\t", " ")
    if len(oui) in (6, 7, 9):
        by_vendor[name].append(oui.upper())
with open(dst, "w", encoding="utf-8") as f:
    for name in sorted(by_vendor):
        f.write(name + "\t" + ",".join(sorted(by_vendor[name])) + "\n")
print(len(data), "OUIs,", len(by_vendor), "vendors")

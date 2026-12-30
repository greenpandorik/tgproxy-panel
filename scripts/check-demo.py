#!/usr/bin/env python3
"""Offline structural checks for the website's static UI demo."""
from html.parser import HTMLParser
from pathlib import Path
import sys
class DemoParser(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.lang = ''
        self.tabs = []
        self.panels = []
        self.videos = []
        self.sources = []
        self.scripts = []
        self.feed(path.read_text())
    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == 'html': self.lang = d.get('lang')
        if d.get('role') == 'tab': self.tabs.append(d.get('data-tab'))
        if d.get('role') == 'tabpanel': self.panels.append(d.get('id'))
        if tag == 'video': self.videos.append(d)
        if tag == 'source' and d.get('type') == 'video/mp4': self.sources.append(d)
        if tag == 'script' and d.get('src'): self.scripts.append(d['src'])

root=Path(sys.argv[1] if len(sys.argv)>1 else '_site')
for lang, prefix in [('ru',''),('en','en/')]:
    p=DemoParser(root/prefix/'demo/index.html')
    assert p.lang == lang, (lang, p.lang)
    assert p.tabs == p.panels == ['overview','activity','backups','updates'], lang
    assert len(p.scripts)>=1
    landing=DemoParser(root/prefix/'index.html')
    assert len(landing.videos)==1 and landing.sources, lang
    assert not any('autoplay' in v for v in landing.videos), 'request user playback'
    assert all(v.get('preload')=='none' and 'controls' in v for v in landing.videos),lang
    for video in landing.videos:
        assert (root/prefix/video['poster']).resolve().is_file(), video
    for src in landing.sources:
        assert (root/prefix/src['src']).resolve().is_file(), src
for lang in ('ru','en'):
    assert (root/'demo'/('tour-'+lang+'.mp4')).stat().st_size>10000
print('Static demo checks passed: two languages, four connected tabs, video sources, manual playback.')

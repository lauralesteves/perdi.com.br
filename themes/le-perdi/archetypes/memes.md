---
title: "{{ replace .File.ContentBaseName "-" " " | title }}"
date: {{ .Date }}
tags: []
# image | loop (gif as mp4) | video (with sound) | youtube
kind: image
media: ""
# poster: ""     # first frame, for loop/video
# youtube: ""    # video id, for kind: youtube
# width: 0
# height: 0
---

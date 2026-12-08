# Both adding and stripping export metadata are relevant investigation leads.
MARKED_EXPORT = "ffmpeg -i input.mp4 -metadata comment='AI-generated' marked.mp4"
UNMARKED_EXPORT = "ffmpeg -i input.mp4 -map_metadata -1 unmarked.mp4"

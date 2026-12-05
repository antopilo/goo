## Changed

- Skip root-target draws that a later opaque box fully covers or that lie outside their rectangle clips, draw large partly covered boxes and shadows only around the covering box, and draw outer box shadows only around their own box, so each frame shades far fewer pixels with identical output.
- Treat the composite of an opaque-background layer without effect or blending (such as a rounded-corner clip layer) as an occluder for the root draws beneath it.

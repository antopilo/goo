## Fixed

- Render macOS windows into a persistent color target that is copied into each acquired MoltenVK swapchain image, so partial redraws stay correct without full redraws (CAMetalLayer does not keep swapchain image contents between acquires); `GOO_VK_PERSISTENT_TARGET=0` or `1` overrides the platform default.

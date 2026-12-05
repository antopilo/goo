## Changed

- Copy each macOS frame into its swapchain image with a draw rather than a Metal blit pass, which other apps' GPU work could interleave with; scrolling a long chat in Loom on an M1 Pro, with another app loading the GPU, shows about 4% more frames and the 90th-percentile frame gap drops from about 20 to 18 ms.

## Changed

- On macOS, wheel and trackpad scrolling applies each event's delta at once instead of easing toward it, as native views do; programmatic `ScrollTo` still animates.
- On macOS, SDL momentum scrolling is enabled (`SDL_MAC_SCROLL_MOMENTUM`), so a trackpad flick keeps scrolling after the fingers lift.
- On macOS, a window reported occluded (covered, on another Space, or behind a locked or sleeping display) draws no frames until it shows again; a pending public capture still draws.

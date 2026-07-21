# GNOME Screen Lighting

GNOME Quick Settings sliders for external displays.

The built-in laptop panel remains under GNOME's native brightness control. External displays use DDC/CI when available, with an XRandR fallback on X11.

## Install

Latest release:

```bash
curl -fsSL https://raw.githubusercontent.com/yuri12344/gnome-screen-lighting/main/install.sh | bash
```

From a clone:

```bash
./install.sh
```

Install the optional recovery service if GNOME extensions should be re-enabled after an abnormal Shell crash:

```bash
./install.sh --recovery
```

The recovery option disables GNOME's global extension fail-safe after the Shell starts again. It is not enabled by default.

## Display backends

| Display | Backend |
| --- | --- |
| Internal eDP, LVDS or DSI panel | GNOME native control; untouched by this extension |
| External monitor with DDC/CI | Physical brightness through `ddcutil` |
| External monitor on X11 without DDC/CI | Digital brightness through `xrandr` |
| External monitor on Wayland without DDC/CI | Not shown |

For physical monitor brightness on Ubuntu:

```bash
sudo apt install ddcutil
```

The monitor must expose DDC/CI and the user must have access to its I²C device.

## Update behavior

The installer replaces the user-scoped extension and enables it. A GNOME Shell restart may be required when updating an already loaded version. On X11, use `Alt+F2`, enter `r`, and press Enter. On Wayland, log out and back in.

## Uninstall

```bash
./uninstall.sh
```

## Build

```bash
make verify
make build
```

Artifacts are written to `dist/`. Tags matching `v*` publish the extension ZIP and SHA-256 checksums through GitHub Actions.

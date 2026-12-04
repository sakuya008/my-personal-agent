"""Generate the my personal agent mark: a neutron beam piercing a cancer cell.

A filled circle (the cell) is split along the 45-degree diagonal by the channel the beam punches
through it, with a concentric hollow nucleus (even-odd fill); parallel rays approach from the upper
left and the core ray continues a short way past the exit. Every curve is an exact SVG arc on a
24x24 grid, mirror-symmetric about the diagonal.

    python3 gen-mark.py COLOR [--bar] [--json OUT]  > mark.svg

--bar emits the Omarchy bar variant: the bar scales icons to 12 px, so rays and channel are wider
and the channel is left empty. Consumers: packages/client/ui-primitives/src/client/BrandMark.tsx,
apps/web/public favicons and app icons, and the personal-agent.launcher bar widget.
"""
import json
import math
import sys

BAR = "--bar" in sys.argv
C = (12.9, 12.9)
AX = math.radians(45)
U = (math.cos(AX), math.sin(AX))
N = (-U[1], U[0])
R_CELL = 7.3
R_NUC = 2.6
HALF_GAP = 1.15 if BAR else 1.0
S = 1.5 if BAR else 1.0  # ray width scale


def at(s, n=0.0):
    """Point at distance s from the centre along the beam, offset n across it."""
    return (C[0] + U[0] * s + N[0] * n, C[1] + U[1] * s + N[1] * n)


def f(p):
    return f"{p[0]:.3f} {p[1]:.3f}"


def half_disc(r, sign):
    """Circular segment of radius r on one side of the channel: chord, then the minor arc back."""
    h = math.sqrt(r * r - HALF_GAP * HALF_GAP)
    p1, p2 = at(-h, sign * HALF_GAP), at(h, sign * HALF_GAP)
    return f"M{f(p1)}L{f(p2)}A{r} {r} 0 0 {1 if sign > 0 else 0} {f(p1)}Z"


def ray(s0, s1, n, w):
    """Straight ray with round ends from s0 to s1 at offset n, width w."""
    r = w / 2
    a, b = at(s0, n), at(s1, n)
    p1, p2 = (a[0] + N[0] * r, a[1] + N[1] * r), (b[0] + N[0] * r, b[1] + N[1] * r)
    p3, p4 = (b[0] - N[0] * r, b[1] - N[1] * r), (a[0] - N[0] * r, a[1] - N[1] * r)
    return f"M{f(p1)}L{f(p2)}A{r:.3f} {r:.3f} 0 0 0 {f(p3)}L{f(p4)}A{r:.3f} {r:.3f} 0 0 0 {f(p1)}Z"


cell = "".join(half_disc(R_CELL, s) + half_disc(R_NUC, s) for s in (1, -1))
if BAR:
    core = ray(-15.6, -(R_CELL + 0.7), 0.0, 0.95 * S) + ray(R_CELL + 0.7, R_CELL + 2.4, 0.0, 0.95 * S)
else:
    core = ray(-15.6, R_CELL + 2.2, 0.0, 0.95 * S)
rays = core + ray(-15.0, -(R_CELL + 1.6), 2.5, 0.8 * S) + ray(-15.0, -(R_CELL + 1.6), -2.5, 0.8 * S)

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--bar"]
    color = args[0] if args and not args[0].startswith("--") else "#1f1f1f"
    print(f'''<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">
  <path d="{cell}" fill="{color}" fill-rule="evenodd"/>
  <path d="{rays}" fill="{color}"/>
</svg>''')
    if "--json" in args:
        with open(args[args.index("--json") + 1], "w") as fh:
            json.dump({"cell": cell, "rays": rays}, fh, indent=1)

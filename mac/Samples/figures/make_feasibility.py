"""Draw the sample figure used by example.md (synthetic numbers, illustration only)."""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

it = np.arange(0, 200)
fig, ax = plt.subplots(figsize=(6, 3.6), dpi=110)
ax.plot(it, 1 - np.exp(-it / 12), lw=2.4, color="#5b9ade", label="projection layer")
ax.plot(it, 0.78 * (1 - np.exp(-it / 30)), lw=2.4, color="#ec8570", label="penalty")
ax.plot(it, 0.95 * (1 - np.exp(-it / 70)), lw=2.4, color="#66b885", label="augmented Lagrangian")
ax.set_xlabel("iteration")
ax.set_ylabel("feasible runs (fraction)")
ax.set_ylim(0, 1.05)
ax.spines[["top", "right"]].set_visible(False)
ax.legend(frameon=False, loc="lower right")
fig.tight_layout()
fig.savefig(__file__.replace("make_feasibility.py", "feasibility.png"))

"""Write the two display-only v_ase inputs. Never use boundary copies for EMT."""

from argparse import ArgumentParser
from itertools import product
from pathlib import Path

import numpy as np
from ase import Atoms
from ase.build import bulk
from ase.io import write


def include_boundary_sites(atoms):
    # These Cu cells start at the origin. Include the opposite faces as well.
    sites = [
        point + offset
        for point in atoms.get_scaled_positions()
        for offset in product((0, 1), repeat=3)
        if np.all(point + offset <= 1 + 1e-7)
    ]
    return Atoms(["Cu"] * len(sites), scaled_positions=sites, cell=atoms.cell, pbc=False)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new directory for the two .extxyz files")
    folder = parser.parse_args().output
    folder.mkdir(parents=True)
    for name, cubic in (("primitive", False), ("cubic", True)):
        cell = bulk("Cu", "fcc", a=3.61, cubic=cubic)
        shown = include_boundary_sites(cell)
        write(folder / (name + ".extxyz"), shown)
        print(f"{name}: {len(cell)} in ASE, {len(shown)} displayed")

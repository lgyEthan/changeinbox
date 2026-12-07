from ase.build import bulk

A = 3.61  # angstroms


def viewer_cell():
    """Return the Cu cell for the cubic preview."""
    return bulk("Cu", "fcc", a=A, cubic=True)

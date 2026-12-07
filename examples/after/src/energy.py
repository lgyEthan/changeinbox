from ase.calculators.emt import EMT

from src.copper import viewer_cell


def calculation_cell():
    atoms = viewer_cell()
    atoms.calc = EMT()
    return atoms


def energy_per_atom():
    atoms = calculation_cell()
    return atoms.get_potential_energy() / len(atoms)

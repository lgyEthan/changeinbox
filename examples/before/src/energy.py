from ase.build import bulk
from ase.calculators.emt import EMT
from src.copper import A


def calculation_cell():
    atoms = bulk("Cu", "fcc", a=A)
    atoms.calc = EMT()
    return atoms


def energy_per_atom():
    atoms = calculation_cell()
    return atoms.get_potential_energy() / len(atoms)

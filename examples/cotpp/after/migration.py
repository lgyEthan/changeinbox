"""Should the porphyrin be able to respond when CO binds?"""
from ase.constraints import FixAtoms
from ase.mep import NEB
from ase.optimize import FIRE
from ase.io import write
from surface import geometry, CaptureModel


def setup(bound):
    atoms = geometry(bound)
    # Freeze only the Cu slab. Let CoTPP relax as CO binds.
    atoms.set_constraint(FixAtoms(mask=[a.symbol == "Cu" for a in atoms]))
    atoms.calc = CaptureModel()
    return atoms


def run():
    start, final = setup(False), setup(True)
    if not FIRE(final, logfile=None, maxstep=.04).run(fmax=.0008, steps=1200):
        raise RuntimeError("Binding site did not relax")
    images = [start] + [setup(False) for _ in range(15)] + [final]
    band = NEB(images, method='improvedtangent', k=2.)
    band.interpolate(apply_constraint=True)
    opt = FIRE(band, dt=.04, maxstep=.045, logfile="neb.log")
    if not opt.run(fmax=.005, steps=1600):
        raise RuntimeError("Band did not converge")
    write('path.traj', images)
    print(f'{opt.nsteps} steps, residual {band.get_residual():.6f} eV/Å')


if __name__ == '__main__':
    run()

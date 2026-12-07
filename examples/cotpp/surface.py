"""Educational CO capture by a surface-supported cobalt porphyrin.

This is a local mechanical surrogate, not a fitted electronic potential.
Parameters below are illustrative. Only the film and incoming CO respond.
"""
import numpy as np
from ase import Atoms
from ase.build import fcc111
from ase.calculators.calculator import Calculator, all_changes

slab = fcc111('Cu', (10, 10, 3), a=3.615, orthogonal=True, vacuum=15.)
M = len(slab)
TOP = slab.positions[:, 2].max()
bridge = slab.positions[[244,245]].mean(0)
d = np.linalg.norm(slab.positions[244]-slab.positions[245])
origin = bridge + [0.,0.,np.sqrt(2.80**2-(d/2)**2)]
z = np.array([0.,0.,1.])


def porphyrin():
    """Build a saddled CoTPP from four pyrroles and four meso phenyls."""
    atoms, bonds = ['Co'], []
    pts = [origin]
    def add(symbol, pos, parent):
        pts.append(pos)
        atoms.append(symbol)
        bonds.append((parent,len(pts)-1))
        return len(pts)-1

    alphas = []
    for j in range(4):
        a = j*np.pi/2
        e = np.array([np.cos(a),np.sin(a),0.])
        t = np.cross(z,e)
        sign = 1 if j%2 == 0 else -1
        theta = np.deg2rad(21.)*sign
        normal = np.cos(theta)*e-np.sin(theta)*z
        n = add('N',origin+1.975*e+.36*sign*z,0)
        pair, beta = [], []
        for side in (-1,1):
            i = add('C',pts[n]+.805*normal+side*1.115*t,n)
            k = add('C',pts[n]+2.16*normal+side*.683*t,i)
            add('H',pts[k]+1.08*(.8*normal+side*.6*t),k)
            pair.append(i)
            beta.append(k)
        bonds.append(tuple(beta))
        alphas.append(pair)
    for j in range(4):
        a = j*np.pi/2+np.pi/4
        e = np.array([np.cos(a),np.sin(a),0.])
        t = np.cross(z,e)
        tilt = np.deg2rad(-45.)*(-1)**j
        meso_dir = e.copy()
        beta = np.deg2rad(22.)
        e = meso_dir*np.cos(beta)+z*np.sin(beta)
        across = t*np.cos(tilt)+(z*np.cos(beta)-meso_dir*np.sin(beta))*np.sin(tilt)
        meso = add('C',origin+3.49*meso_dir,alphas[j][1])
        bonds.append((meso,alphas[(j+1)%4][0]))
        center = pts[meso]+2.88*e
        ring = []
        for k in range(6):
            a = k*np.pi/3
            direction = -np.cos(a)*e+np.sin(a)*across
            c = add('C',center+1.39*direction,ring[-1] if k else meso)
            ring.append(c)
            if k:
                add('H',pts[c]+1.08*direction,c)
        bonds.append((ring[-1],ring[0]))
    return Atoms(atoms,positions=pts), np.array(bonds)


film, links = porphyrin()
assert film.get_chemical_formula() == 'C44H28CoN4'
REF = film.positions.copy()
I,J = links.T
rest = np.linalg.norm(REF[I]-REF[J],axis=1)
K = np.where(I==0,2.4,32.)
pins = np.full((len(film),3),.65)
pins[0] = [3.,3.,1.25]
pins[[3,6,17,20]] = 4.0
N = M+1
C = M+len(film)
O = C+1


def geometry(bound=False):
    """CO starts in vacuum. The final guess is over a Co–N bridge."""
    p = origin + np.array([1.04,0.,1.90 if bound else 6.20])
    return slab + film + Atoms('CO',positions=[p,p+np.array([.25,0.,1.115])])


class CaptureModel(Calculator):
    implemented_properties = ['energy','forces']

    def calculate(self, atoms=None, properties=('forces',), system_changes=all_changes):
        super().calculate(atoms, properties, system_changes)
        x = self.atoms.positions
        f = np.zeros_like(x)
        u = x[M:C]-REF
        E = .5*(pins*u*u).sum()
        f[M:C] -= pins*u
        dv = x[M+I]-x[M+J]
        lengths = np.linalg.norm(dv,axis=1)
        E += .5*(K*(lengths-rest)**2).sum()
        g = (K*(lengths-rest)/lengths)[:,None]*dv
        np.add.at(f,M+I,-g)
        np.add.at(f,M+J,g)

        def pair(i,j):
            v = x[i]-x[j]
            r = np.linalg.norm(v)
            return r,v/r

        def apply(i,j,grad):
            f[i] -= grad
            f[j] += grad

        # Internal CO stretch, soft angular restraint and a selected approach plane.
        r,b = pair(O,C)
        E += 45.*(r-1.142)**2
        apply(O,C,90.*(r-1.142)*b)
        v = x[O]-x[C]-[.25,0.,1.115]
        E += .5*.85*(v@v)
        apply(O,C,.85*v)
        E += .5*2.*(x[C,1]-origin[1])**2
        f[C,1] -= 2.*(x[C,1]-origin[1])
        # Local two-contact model of a bridging carbonyl. No Cu–CO term.
        for atom, depth, req in [(M,.77,1.88),(N,.50,1.54)]:
            r,b = pair(C,atom)
            t = np.exp(-2.15*(r-req))
            E += depth*(t*t-2*t)
            apply(C,atom,2*2.15*depth*(t-t*t)*b)
        # A local lifting term and steric penalty mimic the proposed bridge response.
        # These couplings encode a qualitative hypothesis, not measured forces.
        r,b = pair(C,M)
        s = 1/(1+np.exp(4.8*(r-2.63)))
        rn,bn = pair(N,M)
        e = .34*np.exp(-2.4*(rn-2.0)) - .61*u[0,2]
        E += s*e
        apply(C,M,-4.8*s*(1-s)*e*b)
        apply(N,M,-2.4*s*(e+.61*u[0,2])*bn)
        f[M,2] += .61*s
        self.results = {'energy':float(E),'forces':f}

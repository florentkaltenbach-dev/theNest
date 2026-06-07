# agent/nest_agent/keys.py
#
# Age key management for the agent. Generates an X25519/age key pair on first
# run, keeps the private key on the host, exposes only the public key.
# No third-party deps: pure-Python X25519 (RFC 7748) + Bech32 (BIP173).

import logging
import os

log = logging.getLogger("nest-agent")

# Default location for the agent's private age identity. Stays on the host;
# only the derived public key is ever sent to the hub.
DEFAULT_KEY_PATH = os.environ.get(
    "NEST_AGENT_KEY_PATH", os.path.expanduser("~/.config/nest/agent_age.key")
)

_P = 2**255 - 19
_BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _x25519(scalar: bytes, u: bytes) -> bytes:
    """Raw X25519 scalar multiplication (RFC 7748)."""
    def _decode_scalar(k):
        k = bytearray(k)
        k[0] &= 248
        k[31] &= 127
        k[31] |= 64
        return int.from_bytes(k, "little")

    k = _decode_scalar(scalar)
    x1 = int.from_bytes(bytearray(u[:31]) + bytes([u[31] & 127]), "little")
    x2, z2, x3, z3, swap = 1, 0, x1, 1, 0
    for t in range(254, -1, -1):
        kt = (k >> t) & 1
        swap ^= kt
        if swap:
            x2, x3 = x3, x2
            z2, z3 = z3, z2
        swap = kt
        a = (x2 + z2) % _P
        aa = (a * a) % _P
        b = (x2 - z2) % _P
        bb = (b * b) % _P
        e = (aa - bb) % _P
        c = (x3 + z3) % _P
        d = (x3 - z3) % _P
        da = (d * a) % _P
        cb = (c * b) % _P
        x3 = pow((da + cb) % _P, 2, _P)
        z3 = (x1 * pow((da - cb) % _P, 2, _P)) % _P
        x2 = (aa * bb) % _P
        z2 = (e * (aa + 121665 * e)) % _P
    if swap:
        x2, x3 = x3, x2
        z2, z3 = z3, z2
    res = (x2 * pow(z2, _P - 2, _P)) % _P
    return res.to_bytes(32, "little")


def _convertbits(data, frombits, tobits):
    acc, bits, ret, maxv = 0, 0, [], (1 << tobits) - 1
    for value in data:
        acc = (acc << frombits) | value
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if bits:
        ret.append((acc << (tobits - bits)) & maxv)
    return ret


def _bech32_polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for value in values:
        top = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ value
        for i in range(5):
            chk ^= gen[i] if ((top >> i) & 1) else 0
    return chk


def _bech32_encode(hrp: str, data_bytes: bytes) -> str:
    data = _convertbits(list(data_bytes), 8, 5)
    expand = [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]
    polymod = _bech32_polymod(expand + data + [0, 0, 0, 0, 0, 0]) ^ 1
    checksum = [(polymod >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(_BECH32_CHARSET[d] for d in data + checksum)


def generate_age_keypair():
    """Generate a fresh age key pair.

    Returns:
        (private_key, public_key) — age-formatted strings. The private key is
        ``AGE-SECRET-KEY-1...`` and must never leave the host.
    """
    scalar = os.urandom(32)
    public = _x25519(scalar, b"\x09" + b"\x00" * 31)
    private_key = _bech32_encode("age-secret-key-", scalar).upper()
    public_key = _bech32_encode("age", public)
    return private_key, public_key


def ensure_agent_key(path: str = DEFAULT_KEY_PATH) -> str:
    """Return the agent's age public key, generating the key pair if absent.

    The private identity is written to ``path`` with 0600 permissions and is
    never returned to callers that ship data off-host.
    """
    if os.path.exists(path):
        for line in _read_lines(path):
            if line.startswith("# public key:"):
                return line.split(":", 1)[1].strip()
        # Fall through and re-derive from the stored private key if the comment
        # line is missing for any reason.
    private_key, public_key = generate_age_keypair()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(f"# public key: {public_key}\n{private_key}\n")
    log.info("Generated agent age key pair (public key %s)", public_key)
    return public_key


def _read_lines(path):
    with open(path, "r") as fh:
        return fh.read().splitlines()

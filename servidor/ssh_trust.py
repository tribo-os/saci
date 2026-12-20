"""First-use confirmation and OpenSSH host trust for one selected SFTP server."""
import base64
import binascii
import hashlib
import ipaddress
import os
from pathlib import Path
import re
import secrets
import subprocess
from tempfile import NamedTemporaryFile
from threading import Lock
import time

from fastapi import HTTPException

KEY_TYPES = {'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'}
PENDING = {}
LOCK = Lock()


def endpoint(host, port):
    host = host.strip().lower()
    if ':' in host:
        try:
            host = str(ipaddress.IPv6Address(host))
        except ValueError as error:
            raise HTTPException(400, 'Endereço IPv6 inválido.') from error
    elif not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?', host):
        raise HTTPException(400, 'Servidor SFTP inválido.')
    return host, port or 22


def source_host(host, port):
    return f'[{host}]:{port}' if port != 22 else host


def has_host_record(path, host, port):
    # OpenSSH resolves plain and hashed names, including host-specific records.
    try:
        result = subprocess.run(['/usr/bin/ssh-keygen', '-F', source_host(host, port), '-f', str(path)],
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=2)
    except (OSError, subprocess.SubprocessError) as error:
        raise HTTPException(503, 'Não foi possível consultar a confiança SSH da conta.') from error
    if result.returncode not in (0, 1) or result.stderr:
        raise HTTPException(409, 'Não foi possível ler o arquivo known_hosts da conta.')
    return result.returncode == 0


def keys_from(text, host, port):
    name = source_host(host, port)
    aliases = {name}
    if port == 22:
        aliases.add(f'[{host}]:22')
    keys = {}
    for line in text.splitlines():
        fields = line.strip().split()
        if not fields or fields[0].startswith('#'):
            continue
        if len(fields) < 3 or fields[0].lower() not in aliases:
            continue
        _, algorithm, value = fields[:3]
        try:
            if algorithm not in KEY_TYPES:
                raise ValueError()
            blob = base64.b64decode(value, validate=True)
            tag = algorithm.encode()
            if len(blob) <= len(tag) + 4 or not blob.startswith(len(tag).to_bytes(4, 'big') + tag):
                raise ValueError()
        except (ValueError, binascii.Error):
            continue
        fingerprint = base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip('=')
        keys[(algorithm, value)] = {'algorithm': algorithm, 'fingerprint': 'SHA256:' + fingerprint}
    return ('\n'.join(f'{name} {algorithm} {value}' for algorithm, value in keys) + '\n', list(keys.values()))


def offer_key(host, port):
    try:
        scan = subprocess.run(['/usr/bin/ssh-keyscan', '-T', '3', '-p', str(port),
                               '-t', 'ed25519,ecdsa,rsa', host],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=5)
    except (OSError, subprocess.SubprocessError) as error:
        raise HTTPException(502, 'Não foi possível obter a chave pública SSH do servidor.') from error
    if len(scan.stdout) > 65536:
        raise HTTPException(502, 'A resposta de chave SSH excedeu o limite.')
    text, fingerprints = keys_from(scan.stdout.decode('ascii', errors='replace'), host, port)
    if not fingerprints:
        raise HTTPException(502, 'O servidor não respondeu com uma chave pública SSH compatível.')
    token = secrets.token_urlsafe(24)
    now = time.monotonic()
    with LOCK:
        for expired, (deadline, *_rest) in list(PENDING.items()):
            if deadline <= now:
                del PENDING[expired]
        if len(PENDING) >= 32:
            raise HTTPException(429, 'Há confirmações SSH em andamento. Tente novamente em instantes.')
        PENDING[token] = (now + 180, host, port, text)
    raise HTTPException(428, {'code': 'ssh_host_key_confirmation', 'token': token,
                              'host': host, 'port': port, 'keys': fingerprints})


def known_hosts_file(config, home, host, port, manual, token):
    # Existing trust takes precedence and is never silently replaced.
    known = home / '.ssh' / 'known_hosts'
    if known.is_file() and has_host_record(known, host, port):
        return str(known)
    identity = hashlib.sha256(f'{host}\n{port}'.encode()).hexdigest()
    path = config / f'known-sftp-{identity}'
    with LOCK:
        if path.is_file():
            return str(path)
        if token:
            candidate = PENDING.pop(token, None)
            if not candidate or candidate[1:3] != (host, port) or candidate[0] <= time.monotonic():
                raise HTTPException(409, 'A confirmação SSH expirou. Clique em Conectar para buscar a chave novamente.')
            text = candidate[3]
        elif manual:
            lines = [line.strip() for line in manual.splitlines() if line.strip() and not line.lstrip().startswith('#')]
            if not lines or any('\0' in line for line in lines):
                raise HTTPException(400, 'Informe uma chave pública SSH válida.')
            name = source_host(host, port)
            text = '\n'.join(f'{name} {line}' if line.split()[0] in KEY_TYPES else line for line in lines) + '\n'
        else:
            text = None

        if text is not None:
            config.mkdir(parents=True, mode=0o700, exist_ok=True)
            config.chmod(0o700)
            temp = None
            try:
                with NamedTemporaryFile(mode='w', dir=config, delete=False) as file:
                    temp = Path(file.name)
                    file.write(text)
                try:
                    result = subprocess.run(['/usr/bin/ssh-keygen', '-lf', str(temp)],
                                            stdin=subprocess.DEVNULL, capture_output=True, timeout=2)
                except (OSError, subprocess.SubprocessError) as error:
                    raise HTTPException(503, 'Não foi possível validar o formato da chave SSH.') from error
                if result.returncode:
                    raise HTTPException(400, 'Chave pública SSH inválida.')
                if not has_host_record(temp, host, port):
                    raise HTTPException(400, 'A chave informada não corresponde ao endereço e à porta desta conexão.')
                # Exclusive link publication prevents concurrent workers from replacing any pin.
                try:
                    os.link(temp, path)
                except FileExistsError:
                    pass
            finally:
                if temp is not None:
                    temp.unlink(missing_ok=True)
            return str(path)
    offer_key(host, port)

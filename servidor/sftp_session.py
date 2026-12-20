"""Connection scoped to the Workspace worker and an approved SSH host key."""

from contextlib import suppress
from datetime import datetime, timezone
import errno
import stat
from threading import RLock, Timer
import time

from fastapi import HTTPException

try:
    import paramiko
except ImportError:
    paramiko = None


def available():
    return paramiko is not None


class SftpSession:
    def __init__(self, host, port, user, known_hosts, password, key_file, base):
        self.options = dict(hostname=host, port=port, username=user, password=password or None,
                            key_filename=key_file, allow_agent=False, look_for_keys=False)
        self.known_hosts = known_hosts
        self.base = base or "."
        self.root = None
        self.lock = RLock()
        self.client = None
        self.sftp = None

    def close(self):
        with self.lock:
            if self.client is not None:
                with suppress(Exception):
                    self.client.close()
            self.client = self.sftp = self.root = None

    def _channel(self, deadline):
        transport = self.client.get_transport() if self.client else None
        if self.sftp and transport and transport.is_active() and transport.is_authenticated() and not self.sftp.get_channel().closed:
            return self.sftp
        self.close()
        remaining = deadline - time.monotonic()
        if remaining <= 1:
            raise TimeoutError()
        budget = min(2, remaining / 4)
        client = self.client = paramiko.SSHClient()
        try:
            client.load_host_keys(self.known_hosts)
            if not client.get_host_keys().lookup(self._host_name()):
                raise HTTPException(409, 'Confira a chave SSH salva para este servidor.')
            client.connect(**self.options, timeout=budget, banner_timeout=budget, auth_timeout=budget,
                           channel_timeout=budget)
            transport = client.get_transport()
            if not transport or not transport.is_authenticated():
                raise EOFError()
            transport.set_keepalive(25)
            channel = transport.open_session(timeout=budget)
            channel.settimeout(budget)
            channel.invoke_subsystem('sftp')
            sftp = paramiko.SFTPClient(channel)
            self.root = sftp.normalize(self.base)
        except BaseException:
            self.close()
            raise
        self.client, self.sftp = client, sftp
        return sftp

    def _host_name(self):
        host, port = self.options['hostname'], self.options['port']
        return host if port == 22 else f'[{host}]:{port}'

    def _at(self, sftp, path):
        resolved = sftp.normalize(path)
        if resolved != self.root and not resolved.startswith(self.root.rstrip('/')+'/'):
            raise HTTPException(403, 'O caminho está fora da pasta configurada.')
        return resolved

    def _call(self, operation, deadline):
        with self.lock:
            def interrupt():
                client = self.client
                if client:
                    with suppress(Exception):
                        client.close()

            timer = Timer(max(0.1,deadline-time.monotonic()),interrupt)
            timer.daemon = True
            timer.start()
            try:
                for attempt in range(2):
                    try:
                        sftp = self._channel(deadline)
                        sftp.get_channel().settimeout(max(0.1, min(3, deadline-time.monotonic())))
                        return operation(sftp)
                    except paramiko.BadHostKeyException as error:
                        self.close()
                        raise HTTPException(409, 'A chave SSH do servidor mudou. Confira a identidade antes de reconectar.') from error
                    except paramiko.AuthenticationException as error:
                        self.close()
                        raise HTTPException(409, {'code': 'sftp_authentication_required',
                            'message': 'A autenticação SFTP expirou ou foi recusada. Reconecte este disco.'}) from error
                    except (OSError, EOFError, paramiko.SSHException) as error:
                        if isinstance(error, OSError) and error.errno in (errno.ENOENT, errno.EACCES, errno.ENOTDIR):
                            raise HTTPException(403 if error.errno == errno.EACCES else 404,
                                                'Caminho remoto indisponível.') from error
                        self.close()
                        if attempt or time.monotonic() + 2 >= deadline:
                            raise HTTPException(502, 'O servidor SFTP não respondeu. Tente novamente.') from error
            finally:
                timer.cancel()

    def list(self, path, deadline):
        def walk(sftp):
            items = []
            # A single outstanding read avoids waiting for many replies after the end of a folder.
            for row in sftp.listdir_iter(self._at(sftp,path), read_aheads=1):
                if time.monotonic() >= deadline:
                    raise TimeoutError()
                mode = row.st_mode or 0
                if stat.S_ISREG(mode) or stat.S_ISDIR(mode):
                    items.append(attributes(row, row.filename))
                if len(items) > 5000:
                    raise HTTPException(413, 'A pasta remota contém itens demais. Abra uma subpasta.')
            return items
        return self._call(walk, deadline)

    def stat(self, path, name, deadline):
        return self._call(lambda sftp: attributes(sftp.lstat(self._at(sftp,path)), name), deadline)

    def read(self, path, offset, limit, expected_size, deadline):
        def read_file(sftp):
            path_on_server = self._at(sftp,path)
            info = sftp.lstat(path_on_server)
            if not stat.S_ISREG(info.st_mode or 0) or info.st_size != expected_size:
                raise HTTPException(409, 'O arquivo mudou. Selecione-o novamente.')
            with sftp.open(path_on_server, 'rb') as stream:
                stream.seek(offset)
                return stream.read(limit)
        return self._call(read_file, deadline)


def attributes(row, name):
    mode = row.st_mode or 0
    modified = datetime.fromtimestamp(row.st_mtime, timezone.utc).isoformat() if row.st_mtime is not None else ''
    return {'Name': name, 'IsDir': stat.S_ISDIR(mode), 'Size': row.st_size or 0, 'ModTime': modified,
            'permissions': stat.filemode(mode) if mode else '', 'mode': mode,
            'owner': str(row.st_uid) if row.st_uid is not None else '',
            'regular': stat.S_ISDIR(mode) or stat.S_ISREG(mode)}

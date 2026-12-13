#!/bin/sh
set -eu
# The trusted, digest-pinned setup runs once inside a new, egress-denied VM.
# The agent never receives the VM's default privileges, environment or network.
if [ "$#" -eq 1 ]; then
  case "$1" in
    probe|run)
      test -f /session/.git/line/assignment.json
      test -f /session/.git/line/symbols.json
      mkdir -p /session/.git/refs/heads /session/.git/objects
      chown -R -h 1000:1000 /session
      ;;
    output) ;;
    *) exit 2 ;;
  esac
  exec unshare --mount --net --pid --fork --kill-child --mount-proc -- /opt/line/isolated.sh private "$1"
fi
test "$1" = private
# A fresh network namespace starts with its loopback device down. Bring up
# only that device so the same isolation check can see it on every kernel.
ip link set dev lo up
mount --make-rprivate /
mount --bind /session /session
mount -o remount,bind,nosuid,nodev /session
mount -t tmpfs -o nosuid,nodev,size=512m,mode=700,uid=1000,gid=1000 tmpfs /tmp
case "$2" in
  probe)
    mount -o remount,bind,ro,nosuid,nodev /session
    set -- node /opt/line/reach.mjs
    ;;
  run)
    test -x /opt/line/bin/agent
    exec >/dev/null 2>&1
    set -- node /opt/line/dist/src/session.js /opt/line/bin/agent
    ;;
  output)
    mount -o remount,bind,ro,nosuid,nodev /session
    umask 077
    exec >/var/lib/unslop-output.json
    set -- node /opt/line/dist/src/sandbox-output.js
    ;;
  *) exit 2 ;;
esac
cd /session
exec setpriv --reuid=1000 --regid=1000 --clear-groups --bounding-set=-all --no-new-privs \
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp CI=1 GIT_TERMINAL_PROMPT=0 "$@"

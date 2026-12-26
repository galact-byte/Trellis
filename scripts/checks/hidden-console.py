"""让 Windows 工具链及其后代共享隐藏控制台，避免每个子命令重新打开窗口。"""
import subprocess
import sys

info = subprocess.STARTUPINFO()
info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
info.wShowWindow = subprocess.SW_HIDE
child = subprocess.Popen(
    sys.argv[2:],
    stdin=subprocess.DEVNULL,
    stdout=sys.stdout,
    stderr=sys.stderr,
    startupinfo=info,
    creationflags=subprocess.CREATE_NEW_CONSOLE,
)
if sys.argv[1] == 'wait':
    sys.exit(child.wait())

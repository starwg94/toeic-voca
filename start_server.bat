@echo off
cd /d "%~dp0"
"C:\Python\Python311\python.exe" -c "import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('8.8.8.8', 80)); print('\n============================================\n  TOEIC VOCA PWA SERVER RUNNING\n  Phone URL: http://' + s.getsockname()[0] + ':8080\n  Press Ctrl+C to stop\n============================================\n'); s.close()"
"C:\Python\Python311\python.exe" -m http.server 8080 --bind 0.0.0.0
pause

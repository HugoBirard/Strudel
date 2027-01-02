#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DESKTOP="$(mktemp)"
trap 'rm -f "$TMP_DESKTOP"' EXIT

cat > "$TMP_DESKTOP" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Strudel Studio
GenericName=Live-Coding DAW
Comment=Studio de Live Coding musical Strudel sans interface tierce
Path=$SCRIPT_DIR
Exec=npm start
Icon=$SCRIPT_DIR/assets/icon.svg
Terminal=false
Categories=AudioVideo;Audio;AudioVideoEditing;Development;
Keywords=strudel;livecoding;music;synth;audio;midi;
StartupWMClass=strudel-studio
EOF

echo "Installation du raccourci Strudel Studio..."

# 1. Applications menu (~/.local/share/applications)
mkdir -p "$HOME/.local/share/applications"
cp "$TMP_DESKTOP" "$HOME/.local/share/applications/strudel-studio.desktop"
chmod +x "$HOME/.local/share/applications/strudel-studio.desktop"
echo "✓ Raccourci ajouté dans le menu d'applications (~/.local/share/applications)"

# 2. Bureau / Desktop si présent
if [ -d "$HOME/Bureau" ]; then
  cp "$TMP_DESKTOP" "$HOME/Bureau/strudel-studio.desktop"
  chmod +x "$HOME/Bureau/strudel-studio.desktop"
  echo "✓ Raccourci créé sur le Bureau ($HOME/Bureau)"
fi

if [ -d "$HOME/Desktop" ]; then
  cp "$TMP_DESKTOP" "$HOME/Desktop/strudel-studio.desktop"
  chmod +x "$HOME/Desktop/strudel-studio.desktop"
  echo "✓ Raccourci créé sur le Bureau ($HOME/Desktop)"
fi

# 3. Met à jour la base de données des applications de bureau si disponible
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" || true
fi

echo "Installation terminée avec succès !"

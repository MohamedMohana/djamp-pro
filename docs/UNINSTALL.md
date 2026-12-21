# Uninstall DJAMP PRO (macOS)

## 1) Stop app and helper

- If the DJAMP Helper is installed, click **Settings → DJAMP Helper → Uninstall Helper**.
- Quit DJAMP PRO.

## 2) Remove local data

This also deletes the databases that DJAMP PRO ran, which are in `services/` inside this folder. Copy what you want to keep first.

```bash
rm -rf "${HOME}/Library/Application Support/DJAMP PRO"
```

Databases you installed with Homebrew stay installed. If you no longer need one, remove it with `brew uninstall`, for example `brew uninstall redis`. If you installed Qdrant or Chroma, `brew untap mohamedmohana/djamp` removes the recipes that DJAMP PRO added after both are uninstalled.

## 3) Remove local CA trust (optional)

```bash
sudo security delete-certificate -c "DJAMP PRO Root CA" /Library/Keychains/System.keychain || true
sudo security delete-certificate -c "DJAMP PRO Root CA" ~/Library/Keychains/login.keychain-db || true
```

## 4) Remove managed hosts block (optional)

Edit `/etc/hosts` and remove lines between:

- `# BEGIN DJAMP PRO MANAGED`
- `# END DJAMP PRO MANAGED`

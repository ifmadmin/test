# Funkkreis

Ein Messenger mit eingebautem Walkie-Talkie für einen festen, internen Kreis –
betrieben auf dem **eigenen Server**, ohne fremde Dienste.

![Chats, Gruppenchat, Funk und dunkles Design](docs/uebersicht.png)

Geschrieben in **PHP, MySQL, HTML, CSS und JavaScript (jQuery)**. Die Android-App
ist eine schlanke Hülle, die diese Web-App anzeigt und um das ergänzt, was eine
Webseite allein nicht kann (Benachrichtigungen im Hintergrund, Kamera, Mikrofon).

## Was die App kann

| Bereich | Funktionen |
|---|---|
| **Chats** | Einzelchats, Gruppen, „Notizen an mich“, Emojis (mit deutscher Suche), Antworten/Zitieren, Reaktionen, Bearbeiten, Löschen (für alle / für mich), Weiterleiten, Sterne, Suche, Entwürfe |
| **Medien** | Fotos (werden automatisch verkleinert), Videos, beliebige Dateien, Kamera, Standort, Bildbetrachter, Medienübersicht je Chat |
| **Sprache** | Sprachnachrichten mit Wellenform und 1×/1,5×/2×-Wiedergabe |
| **Funk** | Walkie-Talkie: Taste halten, beim Gegenüber macht es „düdüt“ und der Funkspruch ist **live** zu hören (ca. 1 Sekunde Verzögerung). Danach steht er als Sprachnachricht im Chat. Funktioniert in Einzelchats und Gruppen. |
| **Anrufe** | Sprach- und Videoanrufe zu zweit und als **Gruppenanruf** mit bis zu 8 Teilnehmern (WebRTC, direkt von Gerät zu Gerät) |
| **Status** | Haken für gesendet/zugestellt/gelesen, „schreibt …“, online / zuletzt online |
| **Ordnung** | Anheften, Stummschalten, Archivieren, Verlauf leeren, Filter „Ungelesen“ und „Gruppen“ |
| **Gruppen** | Mitglieder hinzufügen/entfernen, Admins, Name, Beschreibung, Bild |
| **Konto** | Profilbild, mehrere Geräte gleichzeitig, Geräte abmelden, Passwort ändern |
| **Verwaltung** | Einladungscode, Benutzer sperren, Passwörter zurücksetzen, Admin-Rechte |
| **Aussehen** | Helles und dunkles Design, sechs Akzentfarben, Handy- und PC-Ansicht |
| **Geräte** | Android-App (APK), iPhone und iPad als Web-App auf dem Home-Bildschirm, PC im Browser |

## Aufbau

```
Funkkreis/
├── server/     Die App selbst – kommt auf den Webspace (PHP + MySQL)
│   ├── index.php            Startseite (HTML-Grundgerüst)
│   ├── sw.js                Zeigt Benachrichtigungen an, wenn die App geschlossen ist
│   ├── api/                 Die Server-Seite (PHP)
│   │   ├── config.sample.php   Vorlage für die Konfiguration
│   │   ├── schema.sql          Datenbanktabellen (werden automatisch angelegt)
│   │   ├── index.php           Einstieg: api/?a=bereich.aktion
│   │   ├── lib/                Datenbank, Anmeldung, Datenmodell
│   │   └── actions/            Je Bereich eine Datei: auth, chats, messages, files, ptt, calls, gcalls …
│   ├── assets/              CSS, JavaScript (jQuery), Schrift, Icons
│   └── storage/             Hochgeladene Dateien (von außen nicht erreichbar)
└── android/    Die Android-Hülle (Kotlin, Gradle)
```

Es gibt **keinen Build-Schritt** für den Server: kein Node, kein Composer. Dateien
hochladen, Datenbank eintragen, fertig. Wer etwas ändern will, bearbeitet direkt die
PHP-, CSS- und JS-Dateien.

---

## 1. Server einrichten

### Voraussetzungen

- Webspace mit **PHP 8.0 oder neuer** (Erweiterungen: `pdo_mysql`, `mbstring`, `fileinfo`, `json`;
  für Benachrichtigungen im Browser und auf dem iPhone zusätzlich `openssl` und `curl`)
- **MySQL 5.7+** oder MariaDB 10.3+
- **HTTPS** (zwingend: Mikrofon und Kamera gibt der Browser nur über HTTPS frei)
- Apache (die mitgelieferten `.htaccess`-Dateien regeln den Rest) oder nginx (siehe unten)

### Schritte

1. Den Inhalt des Ordners `server/` auf den Webspace laden, z. B. nach
   `https://chat.example.de/` oder in einen Unterordner wie `https://example.de/funk/`.
2. Eine leere MySQL-Datenbank samt Benutzer anlegen.
3. `api/config.sample.php` nach `api/config.php` kopieren und die Zugangsdaten eintragen.
4. Der Ordner `storage/` muss für PHP **beschreibbar** sein.
5. Die Adresse im Browser öffnen. Die Tabellen (Präfix `fk_`) werden beim ersten
   Aufruf automatisch angelegt.
6. **Registrieren** – die erste Person wird Administrator und braucht keinen Code.
7. Unter *Einstellungen › Verwaltung* steht der **Einladungscode**. Den bekommen alle,
   die mitmachen sollen. Er lässt sich dort jederzeit neu erzeugen oder sperren.

> **Tipp:** Am sichersten liegt der Dateiordner außerhalb des Web-Verzeichnisses.
> Dazu in `config.php` bei `storage_dir` einen anderen Pfad eintragen.

### Update einspielen

Die neuen Dateien aus `server/` einfach über die vorhandenen kopieren. Dabei bleiben
`api/config.php`, der Ordner `storage/` und eine abgelegte `funkkreis.apk`
unangetastet (sie sind in den ausgelieferten Dateien nicht enthalten). Neue
Datenbanktabellen legt die App beim nächsten Aufruf selbst an.

Öffnet jemand die App, während die Dateien noch kopiert werden, zeigt sie
„Funkkreis wird gerade aktualisiert“ und lädt sich von selbst neu, sobald alles
vollständig ist. Wer die App schon offen hat, bekommt die neue Version beim
nächsten Start.

### nginx

nginx kennt keine `.htaccess`. Diese Regeln übernehmen den Schutz:

```nginx
location ~ ^/(storage|api/lib|api/actions)/ { deny all; }
location ~ ^/api/(config.*\.php|schema\.sql)$ { deny all; }
location ~ /\. { deny all; }
location ~ \.php$ {
    include fastcgi_params;
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
    fastcgi_pass unix:/run/php/php8.3-fpm.sock;
    fastcgi_read_timeout 90s;      # die Echtzeit-Abfrage bleibt bis zu 25 s offen
}
```

---

## 2. Android-App

Die Server-Adresse ist fest eingebaut (siehe unten); ohne diese Angabe fragt die App
beim ersten Start einmal danach und merkt sie sich.

### Fertige APK herunterladen

Die aktuelle APK steht auf GitHub unter **Releases** als `funkkreis.apk` bereit –
ohne Anmeldung, der Link lässt sich einfach weitergeben. Am besten direkt auf dem
Handy öffnen, die Datei antippen und die Installation aus „unbekannter Quelle“
erlauben.

Bei jeder Änderung im Ordner `android/` baut GitHub die App automatisch neu
(*Actions › „Funkkreis Android-App“ › letzter Lauf › Artifacts*). Ein neuer Release
entsteht, sobald in `android/app/build.gradle.kts` die Versionsnummer
(`versionCode` und `versionName`) erhöht wird – vorausgesetzt, der
Signaturschlüssel ist hinterlegt (siehe „Feste Signatur“).

### Automatische Aktualisierung

Die App aktualisiert sich vom eigenen Server:

1. Die neue `funkkreis.apk` in den **Hauptordner der Funkkreis-Installation** legen
   (dorthin, wo auch `index.php` liegt). Sie ist dann unter
   `https://…/funkkreis/funkkreis.apk` erreichbar – diese Adresse eignet sich auch
   zum Weitergeben für Neuinstallationen.
2. Der Server liest die Versionsnummer direkt aus der Datei. Ist sie höher als die
   der installierten App, erscheint in der App der Hinweis **„Neue Version
   verfügbar“** mit dem Knopf **Aktualisieren** (beim Start, beim Zurückkehren in
   die App und unter *Einstellungen › App-Version*).
3. Ein Fingertipp lädt die Datei, prüft sie und übergibt sie an Android; dort noch
   einmal „Aktualisieren“ bestätigen. Beim ersten Mal fragt Android zusätzlich, ob
   Funkkreis Apps installieren darf.

Zwei Dinge sind dafür wichtig:

- **Die Versionsnummer muss steigen.** Maßgeblich ist `versionCode` in
  `android/app/build.gradle.kts`. Eine Datei mit gleicher Nummer gilt nicht als neuer.
- **Dieselbe Signatur.** Android ersetzt eine App nur durch eine Version mit
  demselben Schlüssel (nächster Abschnitt). Versionen bis 1.0.1 waren noch nicht
  dauerhaft signiert und müssen deshalb **einmalig** deinstalliert und neu
  installiert werden; die App zeigt dazu eine kurze Anleitung. Chats und Dateien
  liegen auf dem Server und bleiben erhalten.

### Selbst bauen

```bash
cd Funkkreis/android
./gradlew assembleRelease
# Ergebnis: app/build/outputs/apk/release/app-release.apk
```

Benötigt werden Java 17 und das Android SDK (z. B. über Android Studio).

### Fest eingebaute Server-Adresse

Damit niemand die Adresse eintippen muss, steht sie in `android/gradle.properties`:

```
funkkreis.serverUrl=https://jahnkow.de/funkkreis/
```

Bleibt die Zeile leer, fragt die App beim ersten Start nach der Adresse. Für einen
einzelnen Build mit anderer Adresse lässt sich der Lauf auf GitHub auch von Hand
starten (*Run workflow*) und die Adresse dort angeben.

### Feste Signatur (nötig für Aktualisierungen)

Damit alle künftigen Versionen mit demselben Schlüssel signiert werden, muss dieser
einmalig bei GitHub hinterlegt werden:

1. Auf GitHub das Repository öffnen: **Settings › Secrets and variables › Actions ›
   New repository secret**.
2. Name: `FUNKKREIS_SIGNING` – als Wert die eine lange Zeile aus der Datei
   `github-secret.txt` einfügen (Aufbau: `Schlüsselname:Passwort:Keystore-als-Base64`).
3. Unter **Actions** den letzten Lauf von „Funkkreis Android-App“ öffnen und
   **Re-run all jobs** wählen. Danach liegt die signierte `funkkreis.apk` unter
   **Releases**.

Den Schlüssel (`funkkreis.jks` samt Passwort) **sicher aufbewahren und nie ins
Repository legen**: Geht er verloren, lassen sich installierte Apps nicht mehr
aktualisieren, sondern nur neu installieren. Wer ihn besitzt, kann Aktualisierungen
für die App erzeugen.

Einen eigenen Schlüssel erzeugt man so:

```bash
keytool -genkeypair -v -keystore funkkreis.jks -storetype PKCS12 -alias funkkreis \
        -keyalg RSA -keysize 2048 -validity 12000
echo "funkkreis:PASSWORT:$(base64 -w0 funkkreis.jks)" > github-secret.txt
```

Für einen Build auf dem eigenen Rechner die Datei `android/keystore.properties`
anlegen (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`).

### Hintergrundbetrieb

Damit Nachrichten, Anrufe und Funksprüche auch ankommen, wenn die App nicht offen
ist, läuft ein kleiner Dienst mit, der die Verbindung zum eigenen Server hält
(Dauerhinweis „Funkkreis ist empfangsbereit“). **Google-Dienste (Firebase) werden
nicht verwendet** – es fließen keine Daten an Dritte.

- Nach der Anmeldung einmal *Einstellungen › Akku-Optimierung ausschalten* antippen.
  Manche Hersteller (Xiaomi, Huawei, Samsung …) beenden Hintergrund-Apps sonst sehr
  eifrig; ggf. zusätzlich „Autostart“ erlauben.
- Liegt die App nur im Hintergrund, ist sie darauf ausgelegt, Funksprüche weiterhin
  **live** abzuspielen. Wurde sie ganz geschlossen, piept das Handy beim Funkspruch und
  spielt ihn direkt **nach dem Ende** ab.

---

## 3. iPhone, iPad und PC

### iPhone und iPad

Apple erlaubt es nicht, Apps wie eine APK einfach herunterzuladen und zu
installieren – das geht nur über den App Store (mit kostenpflichtigem
Entwicklerkonto). Der Weg ohne App Store ist die **Web-App auf dem Home-Bildschirm**:

1. Die Adresse des Servers in **Safari** öffnen.
2. **Teilen** antippen (Quadrat mit Pfeil nach oben) und **„Zum Home-Bildschirm“** wählen.
3. Funkkreis über das neue Symbol öffnen, anmelden und **Benachrichtigungen einschalten**
   (die App fragt beim ersten Start danach; später unter *Einstellungen*).

Danach verhält sich Funkkreis wie eine App: eigenes Symbol, Vollbild und
Benachrichtigungen auch bei geschlossener App. Die App zeigt diese Anleitung beim
ersten Öffnen in Safari von selbst an.

Was auf dem iPhone anders ist als in der Android-App:

- **Benachrichtigungen** gibt es ab iOS 16.4 und nur in der installierten Web-App.
- **Funk:** Ist die App offen, werden Funksprüche abgespielt – je nach iOS-Version live
  oder direkt nach ihrem Ende. Ist sie geschlossen, kommt eine Benachrichtigung; der
  Funkspruch lässt sich nach dem Antippen abspielen. Ein automatisches Abspielen im
  Hintergrund lässt Apple für Web-Apps nicht zu.
- **Ton zwischen iPhone und Android:** Empfohlen ist iOS 17.4 oder neuer. Ältere
  iPhones können Sprachnachrichten und Funksprüche von Android-Geräten unter
  Umständen nicht abspielen.
- **Anrufe** (auch Gruppenanrufe) klingeln nur, solange die App geöffnet ist; sonst kommt
  eine Benachrichtigung.

### PC und andere Browser

Am PC läuft Funkkreis in jedem aktuellen Browser unter derselben Adresse. In Chrome,
Edge und Firefox lassen sich ebenfalls Benachrichtigungen einschalten; in Chrome auf
Android kann die Seite über *Menü › Zum Startbildschirm hinzufügen* abgelegt werden.

![Funkkreis am PC](docs/pc.png)

### Wie die Benachrichtigungen im Browser funktionieren

Der Browser meldet sich bei seinem Hersteller (Apple, Google oder Mozilla) für
Benachrichtigungen an; der Funkkreis-Server schickt neue Hinweise dorthin, und der
Hersteller stellt sie dem Gerät zu. Der Text ist dabei für genau dieses Gerät
**verschlüsselt** – der Zustelldienst kann ihn nicht lesen, er sieht nur, dass und
wann etwas zugestellt wird. Das Ganze ist freiwillig: Ohne eingeschaltete
Benachrichtigungen wird nichts über fremde Dienste gesendet.

---

## 4. Bedienung in Kürze

- **Funk:** Im Reiter *Funk* einen Kanal (Chat oder Gruppe) wählen und den großen Knopf
  **gedrückt halten**. Loslassen beendet den Funkspruch. In jedem Chat gibt es rechts
  neben dem Textfeld zusätzlich eine kleine Funk-Taste. Wer nicht mithören möchte,
  schaltet das je Kanal mit dem Lautsprecher-Symbol ab. Am PC ist im Funk-Reiter die
  **Leertaste** die Sprechtaste.
- **Sprachnachricht:** Mikrofon antippen, sprechen, Senden antippen.
- **Nachricht lange drücken** (am PC: Rechtsklick): Reagieren, Antworten, Weiterleiten,
  Bearbeiten, Löschen … Nach rechts wischen = antworten.
- **Chat lange drücken:** Anheften, Stummschalten, Archivieren, Verlauf leeren.
- **Text hervorheben:** `*fett*`, `_kursiv_`, `~durchgestrichen~`, `` `Code` ``.

---

## 5. Konfiguration (`api/config.php`)

| Einstellung | Bedeutung |
|---|---|
| `db` | Zugangsdaten der MySQL-Datenbank |
| `app_name` | Name in Titelzeile und Anmeldung |
| `storage_dir` | Ablageort der hochgeladenen Dateien |
| `max_upload_mb` | Größte erlaubte Datei (Standard 200 MB). Hochgeladen wird in 1-MB-Stücken, `upload_max_filesize` der `php.ini` spielt keine Rolle. |
| `poll_timeout` | Sekunden, die die Echtzeit-Abfrage offen bleibt (Standard 25). `0` = kurzes Polling, siehe unten. |
| `poll_interval_ms` | Wie oft der Server währenddessen in die Datenbank schaut (Standard 300 ms) |
| `short_poll_ms` | Abstand der Abfragen beim kurzen Polling (Standard 2500 ms) |
| `ice_servers` | STUN-/TURN-Server für Anrufe |
| `call_max_participants` | Höchstzahl der Teilnehmer eines Gruppenanrufs (Standard 8) |
| `push_contact` | Optionale Kontaktadresse für die Zustelldienste der Browser-Benachrichtigungen |
| `session_days` | Gültigkeit einer Anmeldung (Standard 180 Tage) |
| `ptt_max_seconds`, `voice_max_seconds` | Höchstdauer von Funkspruch bzw. Sprachnachricht |
| `debug` | Ausführliche Fehlermeldungen (nur zum Testen) |

### Echtzeit und Hosting

Funkkreis braucht keinen WebSocket-Server. Stattdessen hält jede geöffnete App
eine Anfrage offen, bis etwas passiert (**Long-Polling**). Das funktioniert auf
gewöhnlichem PHP-Webspace, belegt aber **pro geöffneter App einen PHP-Prozess**.

- Für kleine Kreise ist das unkritisch. Erlaubt der Hoster nur wenige gleichzeitige
  PHP-Prozesse (manche Shared-Hosting-Tarife: 10–20), kann es bei vielen gleichzeitig
  aktiven Geräten eng werden.
- Abhilfe: `'poll_timeout' => 0` setzen. Dann fragt jede App alle 2,5 Sekunden kurz
  nach. Nachrichten kommen etwas später an, der Funk startet mit bis zu 2,5 Sekunden
  Verzögerung, läuft danach aber genauso flüssig.
- Auf einem eigenen Server (vServer) einfach die Zahl der PHP-Prozesse erhöhen
  (`pm.max_children` bei PHP-FPM).

### Anrufe: STUN und TURN

Bei einem Anruf verbinden sich die beiden Geräte direkt. Damit sie sich über das
Internet finden, hilft ein **STUN-Server** (voreingestellt: `stun.cloudflare.com`;
er erfährt dabei nur die IP-Adressen, keine Inhalte). In manchen Mobilfunk- und
Firmennetzen klappt die direkte Verbindung trotzdem nicht – dann wird ein eigener
**TURN-Server** (z. B. [coturn](https://github.com/coturn/coturn)) benötigt und in
`ice_servers` eingetragen. Im selben WLAN/VPN funktionieren Anrufe auch ganz ohne.

Der **Funk** ist davon unabhängig: Er läuft immer über den eigenen Server und
funktioniert in jedem Netz.

### Gruppenanrufe

In jeder Gruppe starten die Hörer- und Kamera-Knöpfe oben im Chat einen Gruppenanruf.
Bei allen Mitgliedern klingelt es; wer nicht sofort abnimmt, kann später über die
Leiste „Gruppenanruf läuft – Beitreten“ im Chat dazukommen. Der Anruf endet, wenn der
Letzte auflegt, und steht danach mit Dauer und Teilnehmerzahl im Verlauf. Über den
Pfeil oben links lässt sich der Anruf verkleinern, um nebenbei zu chatten.

Technisch verbindet sich dabei **jedes Gerät direkt mit jedem anderen** – einen
eigenen Medienserver braucht es nicht. Das hat Grenzen:

- Jeder Teilnehmer sendet sein Bild an alle anderen. Je mehr Leute, desto mehr
  Datenvolumen und Akku kostet es; die App senkt die Bildqualität deshalb automatisch.
  Für Videoanrufe sind bis etwa 4–5 Teilnehmer angenehm, mit reinem Ton auch 8.
- Die Obergrenze steht in `call_max_participants` (Standard 8).
- Für die Verbindung zwischen je zwei Geräten gilt dasselbe wie bei Einzelanrufen:
  In schwierigen Netzen hilft ein TURN-Server. Ohne ihn kann es vorkommen, dass
  einzelne Teilnehmer einander nicht hören, obwohl sie die übrigen hören.
- Stummgeschaltete Gruppen klingeln nicht; der Anruf ist dort trotzdem sichtbar.

---

## 6. Sicherheit und Datenschutz

- Alle Daten (Nachrichten, Dateien, Konten) liegen ausschließlich in der eigenen
  Datenbank bzw. im Ordner `storage/`. Schrift, Icons und jQuery werden vom eigenen
  Server geladen. Fremde Dienste sind nur an zwei Stellen beteiligt, beide optional:
  der STUN-Server für Anrufe (siehe oben) und – wenn jemand sie einschaltet – die
  Zustelldienste der Browser-Hersteller für Benachrichtigungen im Browser und auf dem
  iPhone (Inhalt verschlüsselt, siehe Abschnitt 3). Die Android-App kommt ohne aus.
- Passwörter werden nur als Hash gespeichert (`password_hash`), Sitzungen als
  SHA-256-Hash eines Zufallswerts in einem `HttpOnly`-Cookie.
- Jede Abfrage prüft, ob man Mitglied des betreffenden Chats ist. Dateien werden nur
  über die API nach dieser Prüfung ausgeliefert; unbekannte Dateitypen (HTML, SVG …)
  grundsätzlich nur als Download.
- Schutz gegen eingeschleusten Code (XSS) durch konsequentes Maskieren und eine
  strenge Content-Security-Policy; Schutz gegen fremde Formulare (CSRF) durch
  Pflicht-Header und `SameSite`-Cookie; Bremse gegen Passwort-Raten.
- **Wichtig zu wissen:** Die Übertragung ist per HTTPS verschlüsselt, die Nachrichten
  liegen aber lesbar in der Datenbank (keine Ende-zu-Ende-Verschlüsselung wie bei
  WhatsApp oder Signal). Wer Zugriff auf Server und Datenbank hat, kann mitlesen.
- Regelmäßig sichern: die Datenbank **und** den Ordner `storage/`.

---

## 7. Weiterentwickeln

Die API ist bewusst einfach gehalten: `api/?a=messages.send` ruft die Funktion
`api_messages_send()` in `api/actions/messages.php` auf. Daten kommen als JSON und
gehen als JSON zurück.

**Neue Aktion hinzufügen** – Beispiel `api/?a=chats.hello`:

```php
// in api/actions/chats.php
function api_chats_hello(): array
{
    $me = require_user();                    // bricht ab, wenn niemand angemeldet ist
    return ['text' => 'Hallo ' . $me['display_name']];
}
```

```js
// im Browser
FK.api('chats.hello').then(function (r) { FK.ui.toast(r.text); });
```

**Echtzeit:** `emit([$userId, …], 'typ', [...])` legt ein Ereignis in die Tabelle
`fk_events`; die Apps holen es über `sys.poll` ab und `assets/js/realtime.js`
verteilt es an die zuständige Stelle.

| Datei in `assets/js/` | Aufgabe |
|---|---|
| `core.js` | API-Aufrufe, Formatierung, Datenhaltung (`FK.state`) |
| `ui.js` | Dialoge, Menüs, Hinweise, Zurück-Taste |
| `chatlist.js` | Chatliste, Kontakte, Reiter |
| `push.js` | Benachrichtigungen bei geschlossener App (Web-Push), Installationshinweis fürs iPhone |
| `update.js` | Aktualisierung der Android-App vom eigenen Server |
| `chatview.js` | Geöffneter Chat: anzeigen, schreiben, senden |
| `media.js` | Bilder verkleinern, Hochladen, Mikrofon, Player, Bildbetrachter |
| `funk.js` | Walkie-Talkie (senden und live empfangen) |
| `call.js` | Sprach- und Videoanrufe zu zweit |
| `gcall.js` | Gruppenanrufe (jeder mit jedem verbunden) |
| `emoji.js`, `sound.js` | Emoji-Auswahl, Töne (werden im Browser erzeugt) |
| `settings.js` | Einstellungen, Profil, Gruppeninfo, Verwaltung |
| `realtime.js`, `app.js` | Echtzeit-Schleife, Start und Anmeldung |

Farben und Abstände stehen als Variablen ganz oben in `assets/css/app.css`.

**Versionsnummer der Server-Dateien:** Sie steht an zwei Stellen, die zusammenpassen
müssen – in `api/version.php` und als `FK.VERSION` in `assets/js/core.js`. Die App
vergleicht beide beim Start und erkennt so ein halb eingespieltes Update.

---

## 8. Stand der Tests

Automatisch im Browser (Chromium) mit mehreren gleichzeitig angemeldeten Benutzern
geprüft, sowohl mit dem PHP-Testserver als auch unter Apache in einem Unterordner
(PHP 8.3, MySQL 8.0):

- Registrierung mit Einladungscode, Anmeldung, mehrere Geräte, Sperren von Konten
- Text, Fotos, Videos, Dateien, Standort, Sprachnachrichten, Antworten, Reaktionen,
  Bearbeiten, Löschen, Weiterleiten, Suche, Lesebestätigungen, Gruppenverwaltung
- Funk: Live-Empfang während des Sprechens, belegter Kanal, Abbruch, späteres Abspielen
- Sprach- und Videoanruf einschließlich Ablehnen und verpasstem Anruf
- Gruppenanruf mit vier Teilnehmern (Bild und Ton von jedem zu jedem), späteres
  Beitreten, Auflegen einzelner, Obergrenze, Wechsel auf ein zweites Gerät
- Zugriffsschutz (fremde Chats und Dateien), eingeschleuster Code, gefährliche Dateien
- Kurzes Polling und Wiederverbinden nach einem Serverausfall
- Einspielen eines Updates bei geöffneter App (halb kopierte Dateien, alte Startseite)
- Aktualisierung der Android-App: Auslesen der Version aus der APK, Hinweis und Ablauf
  in der Oberfläche (die Installation selbst nur mit nachgebildeter Android-Hülle)
- Browser-Benachrichtigungen: Verschlüsselung und Signatur gegen eine unabhängige
  Bibliothek geprüft, Versand nur an Geräte, die gerade nicht in die App schauen
- Tonformate des iPhones (MP4/AAC): Sprachnachricht abspielen, Funk live mithören

**Noch nicht auf einem echten Gerät erprobt** ist die Android-Hülle: Sie lässt sich
fehlerfrei bauen, und ihre Schnittstellen zur Web-App sind getestet – das Verhalten
im Hintergrund (Benachrichtigungen, Funk bei geschlossener App, Lautsprecher-Umschaltung
bei Anrufen) muss sich aber auf den eigenen Handys noch bewähren, da sich Hersteller
hier unterschiedlich verhalten. Anrufe über Mobilfunk hängen zusätzlich vom Netz ab
(siehe TURN).

Ebenfalls **nicht auf einem echten Gerät erprobt** ist die Nutzung auf dem **iPhone**.
Geprüft sind die Bausteine dafür – Tonformate, Benachrichtigungen, Anzeige der
Installationshinweise –, aber nur in Chromium; ein iPhone stand für die Tests nicht
zur Verfügung. Insbesondere die Zustellung der Benachrichtigungen über Apple, das
Verhalten der Bildschirmtastatur und das Live-Mithören beim Funk müssen dort noch
ausprobiert werden.

---

## Verwendete freie Bausteine

jQuery (MIT), Lucide Icons (ISC), emojibase (MIT), Schrift Figtree (SIL OFL 1.1).
Die Lizenztexte liegen in `server/assets/LICENSES.txt` und `server/assets/fonts/OFL.txt`.

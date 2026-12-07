# Référence technique

Détail du fonctionnement de Ptychozoon. Pour l’installation et la prise en main, voir le [README](../README.md).

## Prérequis de compilation

- Node.js 22.13 ou plus récent (version épinglée dans `.nvmrc`, utilisée par la CI)
- npm
- Rust stable (1.90 ou plus) et Cargo ; `rust-toolchain.toml` fixe le canal stable et ses composants
- Sous Linux : WebKitGTK 4.1 et les bibliothèques de développement GTK 3
- Une connexion réseau uniquement pour `npm install`. L’interface ne charge rien depuis Internet : xterm (`@xterm/xterm`, `@xterm/addon-fit`) et Lucide sont copiés depuis `node_modules`, et la feuille Tailwind est compilée localement.

Sous Debian / Ubuntu, les paquets WebKitGTK / GTK ressemblent souvent à :

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev
```

Les noms exacts dépendent de la distribution. Sans WebKitGTK, `npm start` échoue à la compilation Tauri.

## Ce que fait la fenêtre

- Déplacer les nœuds, panoramiquer le fond, zoomer à la molette. Le fond n’a pas de bord : les positions (`x`, `y`) sont des pixels du monde, absolus, et rien ne borne le panoramique ni le placement. La grille de 40 px (`renderer/js/app/grid.js`) est un motif répété depuis l’origine, avec les lettres de colonne et les numéros de ligne des cases visibles ; un nœud affiche sa case (`C7`).
- **Recherche** (`Ctrl+F` / `Cmd+F`) : le champ de la barre d’outils filtre les nœuds par nom, adresse (IPv4 ou IPv6, partielle), type, zone ou statut, sans tenir compte de la casse. Filtres : `status:down` (`up`, `down`, `unknown`), `vlan:10` (exact), `zone:dmz`, `type:server` (icône ou type de conteneur), `ip:10.0.`, `name:"core switch"` ; plusieurs valeurs séparées par des virgules (`status:down,unknown`), `-` pour exclure (`-type:docker`), les termes se cumulent. Les nœuds trouvés sont surlignés, les autres estompés, ainsi que les liens entre deux nœuds estompés. `Entrée` / flèches passent d’un résultat à l’autre et centrent la vue (compteur `n / m`) ; `Échap` efface la recherche. La logique est dans `renderer/js/search.js`.
- **Admin** édite le **même document** de topologie que le canevas, dans la même fenêtre. Une sauvegarde conserve les liens, ports, conteneurs et zones VLAN.
- **Découvrir** envoie un ping sur une plage IPv4 et lit la table ARP locale. La plage est remplie d’après l’interface choisie : `192.168.1` et `1`–`254` pour un /24, ou une plage sur le troisième octet (`10.0.16-31`) pour un réseau plus large, jusqu’à 16 blocs de 256 adresses (un /20). Un réseau plus large encore est limité au /20 qui contient l’adresse de l’interface. Les adresses `.0` et `.255` de chaque bloc ne sont pas sondées. Les voisins IPv6 sont ensuite lus dans la table des voisins du système (voir [IPv6](#ipv6)) et proposés, décochés, dans la liste. Après le balayage, chaque hôte est enrichi sans ralentir le scan (`network_enrich`) : nom DNS inverse (PTR) via le résolveur du système (16 requêtes en parallèle au plus, 1,5 s maximum chacune) et fabricant déduit de l’adresse MAC (OUI). Une MAC administrée localement (bit `0x02` du premier octet, adresses Wi-Fi aléatoires) est affichée `Private/random`. La liste propose un nom de nœud (nom PTR court, sinon fabricant + dernier octet), modifiable, et une icône devinée du nom ou du fabricant. **Add Selected to Canvas** crée les nœuds (nom, adresse, `mac`, icône) en ignorant les adresses déjà présentes, les place en grille autour du centre de la vue, puis enregistre le document. La table OUI (`src-tauri/data/oui.txt`, ~550 Ko) est construite à partir du registre public IEEE MA-L (`https://standards-oui.ieee.org/oui/oui.csv`) ; on la régénère avec `node scripts/build-oui.js oui.csv`. Quand l’IEEE attribue un ancien préfixe à plusieurs organisations, la première listée est gardée.
  - **Empreinte** (colonne **Device**) : pour 32 hôtes au plus dont le fabricant est Ubiquiti ou Proxmox (ou dont le nom évoque un de leurs produits), `network_identify` essaie HTTPS 443 et 8443, puis HTTP 8080 et 80, lit l’en-tête `Server` et les 32 premiers Kio de la page, et nomme l’appareil quand la page annonce UniFi OS, UniFi Network, UniFi Protect, UniFi Talk, AirOS ou EdgeOS. Le certificat n’est pas vérifié (ces équipements sont en autosigné), les redirections ne sont pas suivies, et une page ordinaire n’est jamais étiquetée. Le résultat remplit la colonne **Device** et sert à proposer le nom (`UniFi OS 42`) et l’icône. Le code est dans `src-tauri/src/identify.rs`.
- **Supervision** : chaque nœud est sondé (ping ICMP, ou connexion TCP si un port est défini). L’intervalle par défaut est de 5 s (`settings.probeIntervalMs`). L’état reste `unknown` jusqu’à deux résultats concordants (`settings.confirmations`) ; un seul échec ne bascule pas le nœud. Au plus une vingtaine de sondes tournent en parallèle. L’historique court est écrit à part dans `status.json`.
  - **Sondes enrichies** (facultatif, champ `probe` du nœud, éditable dans Admin sous « Checks ») : quand `probe` est présent, il remplace le ping / port par défaut ; le nœud est `up` seulement si **toutes** les vérifications passent. Un nœud sans `probe` garde exactement le comportement précédent. Format :
    ```json
    "probe": {
      "ping": true,
      "tcp":  { "ports": [22, 443], "mode": "all" },
      "http": { "scheme": "https", "port": 8443, "path": "/health", "expectStatus": "200-399", "timeoutMs": 3000, "insecureTls": false },
      "dns":  { "name": "example.com", "type": "A", "port": 53, "timeoutMs": 2000 }
    }
    ```
    `tcp.mode` vaut `all` (tous les ports doivent répondre, au plus 16) ou `any` (un seul suffit). L’URL HTTP est construite à partir de l’adresse du nœud (aucun champ `host` ni `url` : un fichier importé ne peut pas viser un autre hôte), les redirections ne sont pas suivies, le statut attendu est `200-399` par défaut. `insecureTls` (HTTPS seulement, désactivé par défaut) accepte un certificat auto-signé. Le contrôle DNS envoie une requête A ou AAAA en UDP au nœud, considéré comme serveur DNS ; il réussit si une réponse contient au moins un enregistrement. Le résultat indique la vérification en échec dans un court `detail` (ex. `http 503 (expected 200-399)`, `tcp 443 closed`, `dns: NXDOMAIN`), affiché en infobulle sur l’état du nœud. Les mêmes règles sont validées dans `renderer/js/probe-checks.js` et `src-tauri/src/probe_kinds.rs` (cas partagés dans `test/fixtures/probe-checks.json`) ; un `probe` invalide fait refuser le document. HTTPS passe par `reqwest` avec rustls (aucune dépendance OpenSSL). Une adresse IPv6 lien-local avec zone n’est pas prise en charge pour HTTP.
- **Latence et disponibilité** : chaque sonde mesure un temps aller-retour. Pour le ping, il est lu sur la ligne de réponse (`time=12.3 ms` sous Linux et macOS, `time=12ms`, `time<1ms`, `temps=12 ms` ou `temps<1ms` sous Windows en anglais ou en français ; `<1ms` compte pour 0,5 ms) ; pour TCP, c’est la durée de la connexion. L’événement `monitor-status` garde ses champs (`status`, `responseTime`, `history`) et ajoute `reachable` (résultat brut de cette sonde, avant confirmation) et `rtt` (ms, `null` en cas d’échec). La fenêtre garde les 120 derniers résultats par nœud (`renderer/js/history.js`, amorcés depuis `status.json`). Au survol d’un nœud ou de sa ligne dans la liste des hôtes, une infobulle affiche la latence actuelle, min / moy / max, le taux de disponibilité et une courbe (interrompue à chaque échec, marqué en rouge).
- **Alertes de changement d’état** : quand la supervision confirme qu’un nœud passe de `up` à `down` (ou l’inverse), une notification système est affichée (« <nœud> is down » / « is back up », avec l’adresse). Le premier état confirmé et les passages par `unknown` ne sont jamais signalés. Une bascule annulée en moins de 3 s est ignorée ; au plus une notification par nœud pendant le délai de `settings.alertCooldownMs` (60 s par défaut, 5 s à 1 h) — l’état final est signalé à la fin du délai s’il diffère du dernier annoncé. Si plus de 5 nœuds changent dans la même rafale, une seule notification de synthèse est affichée. Désactivable via `settings.alertsEnabled` ; les deux réglages sont dans l’en-tête de l’**Admin** (« Alerts », « Cooldown »). Un document sans ces champs reçoit les valeurs par défaut. La logique est dans `renderer/js/alerts.js` ; l’affichage passe par `tauri-plugin-notification` (commande `alerts_notify`).
- **Lien actif / secours** : si un nœud a un lien `primary` et un lien `failover`, le lien actif est le primaire tant que le voisin primaire répond ; sinon le secours si son voisin répond ; sinon le primaire (en panne). Seul le lien actif est animé. Le secours reste visible, en attente, tant que le primaire répond.
- **Ports** : un câble est bidirectionnel ; le haut d’un nœud reçoit le lien vers son parent, le bas ceux de ses enfants. Les points d’accroche par défaut (`IN`, `OUT`) et ceux qu’ajoute une poignée de côté (`TOP`, `LEFT 2`…) n’ont pas d’étiquette sur le canevas ; un vrai nom de port (`Port 5`, `eth0`) est affiché, et le nœud s’élargit (ports du haut ou du bas) ou s’allonge (gauche, droite) pour que ces noms ne se chevauchent pas : 56 px par port nommé, 140 px au minimum (`TopologyCanvas.nodeSize`). Le fichier garde ces noms tels quels (`TopologyCanvas.portLabel`).
- **Déplacer un invité** : un nœud rangé dans un conteneur (invité Proxmox, service Docker…) se glisse vers une autre zone VLAN du même conteneur, vers la partie *Unassigned*, vers un autre conteneur, ou hors de tout conteneur sur le canevas, à l’endroit du dépôt. La zone ou le conteneur visé s’allume en vert ; le glisser ne commence qu’après quelques pixels, donc le double-clic ouvre toujours le formulaire. Un seul *Annuler* défait le déplacement (`renderer/js/app/child-drag.js`, `Topology.moveToContainer`).
- Clic droit sur un nœud pour ouvrir une session SSH dans le panneau latéral. Mot de passe et clé privée sont pris en charge (clés OpenSSH et fichiers PuTTY `.ppk`).
- **Clés d’hôte SSH (TOFU)** : à la première connexion à un `hôte:port`, la connexion est refusée tant que l’utilisateur n’a pas confirmé l’empreinte SHA256 de la clé présentée par le serveur (boîte de dialogue dans la page, *Cancel* sélectionné par défaut). Après confirmation, la clé est mémorisée. Si un hôte connu présente une autre clé, la connexion est refusée (attaque de l’homme du milieu possible, ou serveur réinstallé) ; la boîte de dialogue d’erreur propose d’oublier la clé enregistrée, et la connexion suivante redemande une confirmation.
- Import et export de la topologie en JSON. Un export **ne contient aucun** mot de passe ni passphrase de clé. Il indique seulement, sur chaque nœud, si un secret existe et s’il s’agit d’un mot de passe ou d’une passphrase (`sshSecret.type`).
- **Export image** (bouton *Image*) : PNG (échelle 1x ou 2x) ou SVG autonome, sur fond sombre ou clair. Le SVG contient nœuds, libellés, liens, conteneurs, zones VLAN et flux de backup (flèches pointillées, pointe et légende à la couleur de leur état, sans animation), avec styles embarqués, sans script ni ressource externe ; les icônes Lucide et SVG sont recopiées après filtrage, une icône URL est remplacée par l’initiale du nœud. Le PNG est rastérisé depuis ce SVG. L’écriture passe par la commande `image_export` et la boîte « Enregistrer sous » du système : le contenu est vérifié (signature PNG, SVG sans contenu actif) et l’extension `.png` / `.svg` est imposée. La construction du SVG est dans `renderer/js/export.js`.

## Actions rapides (clic droit sur un nœud)

- **Copy Address** copie l’adresse du nœud (sans crochets) dans le presse-papiers (`navigator.clipboard`, avec repli `execCommand('copy')`).
- **Open Web UI** ouvre `http(s)://adresse[:port]/` dans le navigateur du système (`tauri-plugin-opener`). L’URL est reconstruite côté Rust (`src-tauri/src/actions.rs`) à partir de l’adresse validée : seuls `http` et `https` sont possibles, une IPv6 est mise entre crochets (zone écrite `%25zone`). Champs optionnels du nœud : `webUrlScheme` (`http`/`https`, sinon `https` pour les ports 443 et 8443, `http` ailleurs) et `webPort` (1–65535). La fenêtre n’a pas la permission générique `opener:*`.
- **Traceroute** lance `traceroute -n -m 30 -w 2 -q 3` (Linux ; `-6` pour une IPv6, repli sans `-n` puis `traceroute6` pour le traceroute GNU inetutils), `traceroute`/`traceroute6` (macOS, BSD) ou `tracert -d -h 30 -w 2000` (Windows, `-6` en IPv6). L’hôte passe par `normalize_host` et est un argument séparé, sans shell. Arrêt forcé après 30 s ; la sortie déjà lue est renvoyée. Les sauts sont analysés en `{hop, address, rtts}` (`*` → `null`, `<1 ms` → 1) et affichés dans une fenêtre.
- **Wake-on-LAN** (visible si le nœud a une `mac`) envoie un paquet magique UDP (6 × `0xFF` puis 16 × la MAC, 102 octets) sur le port 9, vers `255.255.255.255` ou l’adresse IPv4 `wolBroadcast` du nœud (par ex. `192.168.1.255`). La MAC est acceptée sous la forme `aa:bb:cc:dd:ee:ff`, `aa-bb-…`, `aabb.ccdd.eeff` ou `aabbccddeeff`, et enregistrée en `aa:bb:cc:dd:ee:ff` ; les adresses nulle, broadcast et multicast sont refusées. Un nœud ajouté depuis la découverte garde la MAC lue dans la table ARP.

Les champs `mac`, `wolBroadcast`, `webUrlScheme` et `webPort` sont optionnels et se règlent dans « Quick Actions » du formulaire de nœud. Une valeur invalide trouvée dans un fichier est ignorée au chargement (`topology.js` et `topology.rs`) ; les anciens fichiers se chargent sans changement.

## Où est stockée la topologie

Si vous avez déjà utilisé la build Electron, l’application continue d’utiliser ce fichier :

- Linux : `~/.config/custom-network-topology/config.json`
- macOS : `~/Library/Application Support/custom-network-topology/config.json`
- Windows : `%APPDATA%\custom-network-topology\config.json`

Une installation neuve utilise le répertoire de config Tauri pour `app.ptychozoon` (par exemple `%APPDATA%\app.ptychozoon\config.json` sous Windows). Si ce répertoire n’a pas encore de topologie, les fichiers de l’ancien répertoire `com.custom.network-topology` y sont copiés au démarrage. Au premier lancement, `renderer/config.json` y est copié.

Les mots de passe SSH et les passphrases de clé **ne sont pas** écrits dans ce fichier. Chacun est stocké dans le **trousseau du système** (service `app.ptychozoon`, compte du type `ssh/<id du nœud>/password` ou `ssh/<id du nœud>/passphrase`). Le fichier de topologie ne conserve que `sshSecret.type` (`password` ou `passphrase`) lorsqu’un secret existe. Un secret absent du service est cherché sous l’ancien service `custom-network-topology` et déplacé. Si le trousseau est indisponible, l’enregistrement d’un mot de passe est refusé : il n’est pas écrit en clair. Un mot de passe déjà scellé en `enc:v1:` est déplacé vers le trousseau au prochain chargement réussi. Une valeur écrite par le safe storage d’Electron ne peut pas être déchiffrée ; le fichier reste inchangé et l’application le signale.

Les clés d’hôte SSH acceptées sont dans `known_hosts.json`, dans le même dossier que le fichier de topologie. Chaque entrée `hôte:port` contient l’algorithme, l’empreinte SHA256 et la clé publique complète. Pour une adresse IPv6, la clé est `[adresse]:port` (par exemple `[2001:db8::1]:22`), avec l’adresse sous sa forme canonique compressée en minuscules ; les entrées IPv4 et nom d’hôte existantes gardent leur format. Ce fichier ne contient aucun secret.

La section **SSH host keys** du panneau Admin liste ces entrées (hôte, port, algorithme, empreinte SHA256, date d’ajout), avec un filtre et un bouton **Forget** par ligne (après confirmation ; la connexion suivante redemande l’empreinte). Le bouton **Import from OpenSSH known_hosts…** ouvre un sélecteur placé sur `~/.ssh/known_hosts` et importe les lignes `hôte`, `[hôte]:port` et les listes séparées par des virgules, pour les clés `ssh-ed25519`, `ecdsa-sha2-*` et `ssh-rsa`. Sont ignorés et comptés : les entrées hachées (`|1|…`, le nom d’hôte n’est pas récupérable), les lignes `@cert-authority` / `@revoked`, et les lignes invalides ou d’un autre type ; les motifs à joker (`*`, `?`, `!`) sont écartés. Quand le fichier donne plusieurs clés pour un même `hôte:port`, seule la clé préférée par le client (ed25519, puis ECDSA, puis RSA) est retenue. Une clé déjà enregistrée et différente n’est jamais remplacée : elle est signalée comme conflit et reste inchangée.

## IPv6

- **Adresse d’un nœud** : une IPv4, un nom d’hôte, ou une IPv6 littérale — complète (`2001:db8:0:0:0:0:0:1`), compressée (`2001:db8::1`, `::1`) ou avec IPv4 embarquée (`::ffff:192.0.2.1`). Une zone (`fe80::1%eth0`, `fe80::1%12` sous Windows) n’est acceptée que sur une adresse lien-local (`fe80::/10`). La forme entre crochets `[::1]` est acceptée à la saisie et enregistrée sans crochets. Les mêmes règles sont appliquées dans la fenêtre (`renderer/js/hosts.js`) et dans le backend (`src-tauri/src/hosts.rs`) ; aucune valeur ne passe par un shell, et espaces, métacaractères et `-` initial restent refusés.
- **Ping** : une cible IPv6 utilise `ping -6` sous Linux et Windows, `ping6` sous macOS et BSD. Un nom d’hôte garde le `ping` par défaut du système.
- **Sonde TCP et SSH** : la connexion se fait vers le couple (hôte, port), jamais vers une chaîne `hôte:port` ambiguë. Une adresse lien-local avec zone passe par le résolveur du système.
- **Interfaces locales** : `network_local_info` renvoie d’abord les entrées IPv4 (champs inchangés), puis les adresses IPv6 avec `family: "IPv6"`, `prefix` et `scope` (`link` ou `global`). Le formulaire de découverte n’utilise que les entrées IPv4.
- **Voisins IPv6** : `network_neighbors` lit `ip -6 neigh show` (Linux), `ndp -an` (macOS, BSD) ou `netsh interface ipv6 show neighbors` (Windows). Les entrées incomplètes, en échec, injoignables ou multicast sont ignorées ; une adresse lien-local reçoit la zone de son interface.

## SNMP

Lecture seule, SNMP v2c, activée nœud par nœud (formulaire du nœud ou tableau Admin : case **SNMP**, port, community).

- **Document** : `snmp: { "enabled": true, "port": 161, "version": "2c" }` sur le nœud. Un port invalide redevient 161 ; seule la version `2c` existe.
- **Community** : c’est un secret. Elle est stockée dans le **trousseau du système**, même service que les secrets SSH (`app.ptychozoon`), compte `snmp/<id du nœud>/community`. Le fichier de topologie et les exports ne gardent que le marqueur `snmpSecret: { "type": "community" }`. Une community écrite à la main dans le fichier (`snmp.community`) est déplacée vers le trousseau au chargement ; une community trouvée dans un fichier **importé** est retirée du document et gardée en mémoire, comme les mots de passe SSH importés, puis rangée dans le trousseau quand l’import est confirmé et enregistré (annuler l’import l’oublie). Si le trousseau est indisponible, l’enregistrement est refusé.
- **Relevé** : quand la supervision tourne, les nœuds activés sont interrogés toutes les 30 s (`settings.snmpIntervalSecs`, borné entre 10 et 3600). Client UDP intégré (pas de dépendance système) : délai 1,5 s, une nouvelle tentative. Sont lus `sysName`, `sysDescr`, `sysUpTime`, puis pour au plus 64 interfaces `ifDescr`, `ifName`, `ifOperStatus`, `ifHighSpeed` (sinon `ifSpeed`) et les compteurs `ifHCInOctets`/`ifHCOutOctets` (sinon `ifInOctets`/`ifOutOctets` 32 bits). Le débit (bit/s) vient de la différence entre deux relevés : un compteur 32 bits qui recule a fait un tour, un compteur 64 bits qui recule ou un `sysUpTime` qui baisse (redémarrage) ne donne pas de débit pour cet intervalle.
- **Affichage** : l’infobulle du nœud montre nom, description, uptime, interfaces actives et les plus chargées. Un lien est coloré et épaissi selon sa charge (vert < 30 %, jaune < 60 %, orange < 85 %, rouge au-delà, par rapport à la vitesse de l’interface) si son interface est connue : `snmpIfIndex` ou `snmpIfName` sur le lien (avec `snmpNodeId` pour l’extrémité concernée ; double-clic sur un lien pour le saisir), ou, à défaut, un nom de port du nœud égal au `ifName` ou `ifDescr`.
- **Limites** : pas de SNMPv1 ni v3, pas d’écriture. Une community fausse ne produit qu’une absence de réponse (« No SNMP response »). Le client n’a été testé que sur des trames encodées/décodées, pas contre un vrai agent.

## Invités Proxmox

Le bouton **Proxmox** (barre d’outils, ou depuis la fenêtre de découverte) lit les VM et conteneurs d’un hôte par l’API `https://<hôte>:8006/api2/json` : `GET /version`, `GET /nodes`, puis `/nodes/<nœud>/qemu` et `/nodes/<nœud>/lxc`.

- **Jeton** : créé dans Datacenter → Permissions → API Tokens ; l’identifiant ressemble à `user@realm!nom`, le secret n’est affiché qu’une fois. Le jeton n’est **pas enregistré** : il ne sert qu’à ces requêtes, n’est écrit ni dans le fichier de topologie ni dans le trousseau, et aucun message d’erreur ne le répète.
- **TLS** : le certificat autosigné est accepté par défaut (case décochable). Sans cette case, un certificat refusé donne un message explicite.
- **Port** : 8006 par défaut ; le champ accepte `pve.lan`, `10.0.0.5`, `10.0.0.5:8006`, `https://pve.lan:8006/` et une adresse IPv6.
- **Réseau des invités** : pour chaque invité, `/nodes/<nœud>/<qemu|lxc>/<vmid>/config` donne ses cartes (`net0`…) : MAC, VLAN (`tag=`, 1 à 4094) et IP statique (`ip=`, ignorée si `dhcp`/`manual`). Pour un invité en marche, l’adresse réelle vient de `/lxc/<vmid>/interfaces` (conteneur) ou de l’agent QEMU `/qemu/<vmid>/agent/network-get-interfaces` (VM, s’il est installé et lancé). L’adresse retenue est l’IPv4 réelle de la première carte, sinon une autre IPv4 réelle, sinon l’IP statique. Chaque requête en plus peut échouer (pas d’agent, droit manquant : `VM.Audit`, et `VM.Monitor` ou `VM.GuestAgent.Audit` pour l’agent) : l’invité est alors listé sans cette information.
- **Ajout** : les invités cochés (les invités en marche le sont d’office) deviennent des nœuds sous un conteneur `proxmox` nommé d’après l’hôte, créé au premier import, avec leur adresse et leur MAC. Chaque VLAN devient une zone du conteneur (`VLAN 30`), créée si aucune zone n’a déjà ce numéro ; un invité sans VLAN (VLAN donné par le port du switch, que Proxmox ignore) est rangé par réseau IPv4 /24 d’après son adresse, ou celle déjà saisie sur le nœud : zone `192.168.30.0/24`, badge `LAN` tant que son numéro de VLAN n’est pas saisi dans les zones du conteneur ; une fois saisi, les invités de ce VLAN la rejoignent aussi. Un invité sans adresse reste hors zone. Un invité déjà dans le conteneur (même MAC, sinon même nom, ou nom saisi à la main qui finit par le sien, comme `LXC Zulip` pour `zulip`) est mis à jour au lieu d’être ajouté : son adresse et sa MAC sont complétées si elles manquaient et il rejoint sa zone, son nom reste. L’import s’annule en un seul *Annuler*. La logique est dans `renderer/js/proxmox-map.js`.
- **Limites** : pas de lecture des pools, des étiquettes, du disque ni de l’agent invité ; 8 nœuds et 512 invités au plus ; un nœud hors ligne laisse ses deux listes vides ; pas de vérification du certificat, donc ne pas se fier au nom de l’hôte pour l’authentification.

## Import UniFi

Le bouton **UniFi** (barre d’outils) lit une console UniFi OS (UDM, UCG, Cloud Key Gen2+…) par l’API officielle *Network Integration* (`https://<console>/proxy/network/integration/v1`, en-tête `X-API-KEY`), puis dessine les équipements, les clients et les câbles entre eux. Le code est dans `src-tauri/src/unifi.rs` (requêtes) et `renderer/js/unifi-map.js` (nœuds, câbles, placement).

- **Clé d’API** : créée dans UniFi, Paramètres → Control Plane → Intégrations (UniFi Network 9.1 ou plus récent). Elle n’est **pas enregistrée** : elle ne sert qu’à ces requêtes, n’est écrite ni dans le fichier de topologie ni dans le trousseau, et aucun message d’erreur ne la répète.
- **Requêtes** : `GET /v1/info`, `GET /v1/sites` (le premier site, ou celui dont le nom est saisi), `devices` et `clients` par pages de 200, et le détail de chaque équipement pour son `uplink.deviceId`. 256 équipements et 2048 clients au plus. TLS autosigné accepté par défaut (case décochable), port 443 sauf s’il est donné dans l’adresse.
- **Numéros de port** : l’API officielle ne les donne pas. Si la console accepte aussi la clé sur l’ancienne API (`/proxy/network/api/s/<site>/stat/device` et `stat/sta`), le port du switch, la vitesse du lien montant, le fabricant (`oui`) et le type de la passerelle (`udm`, `ugw`…) y sont lus. Sinon les câbles sont tracés sans numéro de port, et la passerelle est l’unique équipement sans lien montant.
- **Clients** : les clients VPN et Teleport sont ignorés ; les clients Wi-Fi (case) et ceux à MAC privée, administrée localement (case, décochée par défaut) sont facultatifs.
- **Fusion** : un nœud existant est reconnu par sa MAC, puis par son adresse ; il garde son nom et sa position (sa MAC et son adresse sont complétées si elles manquaient). Un second import n’ajoute donc rien. La case « Move cables that UniFi sees elsewhere » (cochée par défaut) déplace le câble d’un nœud vers le parent vu par UniFi ; décochée, un parent déjà tracé est conservé.
- **Câbles** : un lien `primary` du parent vers chaque équipement et client ; quand le numéro est connu, il part d’un port `Port N` créé en bas du parent. Les clients Wi-Fi ont le support `WiFi`, la vitesse vient de l’ancienne API (`1G`, `2.5G`…).
- **Placement** : arbre de haut en bas, passerelle en haut, clients d’un équipement en grille de 6 colonnes sous lui, puis les équipements en aval. Si la passerelle est déjà sur le canevas, l’arbre se place sous elle ; sinon il est posé à droite des nœuds existants. Tout l’import s’annule en un seul *Annuler*.
- **Limites** : pas de VLAN par client (l’API officielle ne le donne pas), pas de console auto-hébergée sans UniFi OS, un seul site par import. Testé sur des réponses construites d’après la spécification publiée par Ubiquiti, pas encore contre une vraie console.

## Flux de backup

Un flux va de la machine sauvegardée à celle qui garde la copie (bouton **Backups** de la barre d’outils, ou clic droit sur un nœud → **New Backup Flow From Here**). Ce n’est pas un câble : il ne compte ni dans la logique parent / secours ni dans l’état « injoignable ». Il est dessiné en pointillés fléchés, avec sa légende (nom, âge du dernier backup) au-dessus des nœuds ; l’export image le reprend tel quel, à la couleur de son état ; la case **Show flows on the canvas** de la liste le masque (`settings.showFlows`), y compris dans l’export.

- **Document** : tableau `flows` au même niveau que `links`. Chaque flux : `id`, `name`, `sourceNodeId`, `targetNodeId`, `tool`, `schedule` (texte libre), `maxAgeHours` (1 à 8784, 26 par défaut) et `check`. Un flux dont une extrémité n’est plus un nœud est retiré ; les champs inconnus sont retirés. Les mêmes règles sont appliquées dans la fenêtre (`renderer/js/flows.js`) et dans le backend (`src-tauri/src/flows.rs`).
- **État** : la vérification donne la date du dernier backup réussi. Le flux est `ok` (vert) tant qu’elle a moins de `maxAgeHours`, `late` (orange) au-delà, `failed` (rouge) si la vérification signale un échec, `unknown` (gris) sans vérification ou si elle n’a pas pu conclure (le motif s’affiche dans la liste et l’infobulle). Le passage à `late` ou `failed` envoie une notification système (si les alertes sont activées).
- **Fréquence** : toutes les 10 minutes tant que la supervision tourne, et à la demande (**Check Now**). Au plus 8 vérifications en parallèle, 30 s maximum chacune. Le backend lit la topologie enregistrée, pas celle que lui passerait la fenêtre.
- **Vérification `folder`** (SSH) : date de la modification la plus récente sous un dossier, sur `depth` niveaux (1 à 5). La commande est construite par l’application : `find -printf` (GNU), sinon `stat -c` (BusyBox) ou `stat -f` (BSD, macOS). Le chemin doit être absolu, sans apostrophe ni caractère de contrôle ; il est placé entre apostrophes. Viser le dossier des instantanés plutôt que les blocs de données : `<datastore>/vm` pour PBS, `<dépôt>/snapshots` pour restic, le dépôt Borg avec une profondeur de 1.
- **Vérification `command`** (SSH) : une commande de l’utilisateur, qui affiche la date du dernier backup réussi (heure Unix en secondes ou millisecondes, date ISO / RFC 3339 ; sans fuseau, c’est l’heure locale) ou une ligne commençant par `FAILED` / `ERROR` suivie du motif. Seule la dernière ligne non vide compte ; un code de sortie non nul rend l’état `unknown`. La commande ne s’exécute **qu’une fois approuvée sur ce poste** : enregistrer le flux dans l’éditeur l’approuve pour ce nœud, et l’approbation est rangée dans `approved_commands.json`, à côté du fichier de topologie (jamais dans la topologie ni dans les exports). Une topologie importée ne peut donc pas lancer de commande avec les mots de passe enregistrés : la confirmation d’import compte ces vérifications, et l’éditeur redemande confirmation pour une commande venue d’un fichier.
- **Connexion SSH** : celle du nœud choisi dans **Run on** (par défaut la destination) : adresse, port, utilisateur, clé ou mot de passe du trousseau, comme le terminal. La clé d’hôte doit déjà être connue (`known_hosts.json`) : une clé inconnue n’est jamais acceptée par une vérification automatique ; ouvrir une fois un terminal SSH vers ce nœud pour vérifier et approuver son empreinte.
- **Vérification `http`** : requête GET (3 redirections au plus, réponse de 256 Kio maximum). Le corps est la date, ou bien `field` désigne un champ JSON par un chemin pointé (`jobs.0.last`).
- **Limites** : un serveur Windows dont le shell SSH par défaut est `cmd` ne comprend pas la commande `folder` ; utiliser `command` avec une commande PowerShell.

## Structure du projet

```
Ptychozoon/
├── src-tauri/              # Commandes Tauri : config, SSH, ping, scan, empreinte, invités Proxmox, sondes, secrets, mises à jour
├── tailwind.css            # Entrée Tailwind : @import, @theme (couleurs, rayons, polices, tailles) et @source ./renderer
├── lib/hosts.js            # Réexporte renderer/js/hosts.js pour les tests Node
├── renderer/
│   ├── index.html          # Fenêtre topologie (aucun script ni gestionnaire en ligne)
│   ├── admin.html          # Éditeur de nœuds (même document), utilisable seul
│   ├── config.json         # Exemple copié au premier lancement
│   ├── css/app.css         # Styles propres à la fenêtre topologie
│   ├── css/dialog.css      # Styles des boîtes de dialogue (les deux pages)
│   └── js/
│       ├── dialog.js       # Boîtes alerte / confirmation / saisie dans la page (WebKitGTK n’affiche pas alert, confirm, prompt)
│       ├── probe-checks.js # Vérifications de sonde par nœud, miroir de probe_kinds.rs
│       ├── flows.js        # Flux de backup : modèle (miroir de flows.rs), légendes, notifications, flèches
│       ├── topology.js     # Document de topologie partagé
│       ├── hosts.js        # Contrôles hôte (IPv4, IPv6, nom) / port / plage, miroir de hosts.rs
│       ├── probe.js        # Confirmation d’état et lien actif
│       ├── alerts.js       # Alertes de changement d’état (anti-rebond, délai, synthèse)
│       ├── canvas.js       # Géométrie du canevas sans bord (grille, zoom, liens, mini-carte)
│       ├── search.js       # Analyse des requêtes de recherche et correspondance des nœuds
│       ├── export.js       # Export image : SVG autonome, PNG, boîte d’options
│       ├── discovery.js    # Découverte : noms et icônes suggérés, dédoublonnage, placement
│       ├── unifi-map.js    # Import UniFi : nœuds, câbles et placement en arbre
│       ├── proxmox-map.js  # Import Proxmox : invités, zones VLAN, mise à jour
│       ├── history.js      # Historique de latence par nœud (tampon, stats, courbe)
│       ├── desktop.js      # window.desktopAPI branché sur Tauri
│       ├── known-hosts-admin.js  # Section « SSH host keys » de l’Admin
│       ├── snmp.js         # SNMP : infobulle du nœud, charge des liens, champs du formulaire
│       ├── admin.js        # Tableau Admin
│       ├── actions.js      # Actions rapides du menu contextuel
│       ├── admin-page.js   # Point d’entrée de admin.html
│       └── app/            # Fenêtre topologie : modules ES, point d’entrée main.js
│           ├── main.js     # Démarrage, chargement du document, liaison des contrôles
│           ├── libs.js     # Réexporte aux modules les globals des scripts ci-dessus
│           ├── state.js    # État partagé (document, sélection, zoom, supervision)
│           ├── util.js, ui.js, io.js, theme.js
│           │               # Utilitaires, toasts et modales, enregistrement / import / export, thème
│           ├── viewport.js, canvas-render.js, canvas-links.js, canvas-edit.js, canvas-view.js
│           │               # Canevas : vue, rendu des nœuds, liens, glisser / relier, mise en page
│           ├── grid.js         # Grille infinie : motif répété depuis l’origine et libellés des cases visibles
│           ├── selection.js, undo.js, minimap.js, host-list.js
│           │               # Sélection rectangulaire, annuler / rétablir, mini-carte, liste des hôtes
│           ├── monitoring.js, latency-ui.js, alert-notifier.js
│           │               # Supervision, infobulle de latence, notifications
│           ├── search-ui.js     # Recherche de la barre d’outils
│           ├── node-form.js     # Formulaire d’ajout / modification de nœud
│           ├── context-menu.js  # Menu clic droit
│           ├── flows-ui.js      # Flux de backup : liste, éditeur, flèches, vérification périodique
│           ├── ssh.js           # Terminal SSH
│           ├── proxmox-ui.js    # Invités Proxmox : jeton, liste, ajout au canevas
│           ├── unifi-ui.js      # Import UniFi : clé d’API, aperçu, ajout au canevas
│           ├── updates.js       # Mise à jour : vérification, modale, progression, redémarrage
│           └── discovery-ui.js  # Fenêtre de découverte
├── scripts/
│   ├── copy-vendor.js      # Copie xterm et Lucide, compile Tailwind dans renderer/vendor
│   ├── dev-server.js       # Sert renderer/ sur 127.0.0.1:1420
│   └── update-manifest.js  # Écrit le latest.json de l’updater à partir des artefacts signés
└── test/                   # hosts, topology, probe, secrets, config, structure du renderer, manifeste de mise à jour
```

Les fichiers de `renderer/js/` sont des scripts classiques qui exposent chacun un global (les tests les chargent avec `require`). `index.html` les charge dans l’ordre, puis `js/app/main.js` en module ; les modules de `js/app/` s’importent entre eux et ne publient rien sur `window`. Aucune page n’ayant de script ni de gestionnaire d’événement en ligne, la CSP limite les scripts à `'self'`.

`renderer/vendor/` est généré par `npm install` (script `postinstall`), puis régénéré avant `tauri dev` et `tauri build` (`beforeDevCommand` / `beforeBuildCommand`). Il n’est pas versionné. Tailwind ne génère que les classes présentes en toutes lettres dans `renderer/` (déclaré par `@source` dans `tailwind.css`) : une classe construite par concaténation dans le JS doit être déclarée avec `@source inline(...)` dans `tailwind.css`. Après une modification de classes hors `npm start`, relancer `node scripts/copy-vendor.js`.

## Configuration

Le canevas et le tableau Admin lisent et écrivent **un seul** document :

```json
{
  "schemaVersion": 1,
  "settings": {
    "showGrid": true,
    "gridSize": 100,
    "snapToGrid": true,
    "theme": "dark",
    "probeIntervalMs": 5000,
    "confirmations": 2
  },
  "nodes": [
    {
      "id": "node_gateway",
      "name": "Gateway Router",
      "address": "192.168.1.1",
      "port": null,
      "icon": "router",
      "iconType": "lucide",
      "x": 50,
      "y": 85,
      "ports": [
        { "id": "node_gateway_in", "name": "IN", "side": "top" },
        { "id": "node_gateway_out", "name": "OUT", "side": "bottom" }
      ]
    }
  ],
  "links": [
    {
      "id": "link_node_internet_primary",
      "sourceNodeId": "node_gateway",
      "sourcePortId": "node_gateway_out",
      "targetNodeId": "node_internet",
      "targetPortId": "node_internet_in",
      "role": "primary",
      "medium": null,
      "speed": null
    }
  ],
  "ports": [
    { "id": "node_gateway_out", "name": "OUT", "side": "bottom", "nodeId": "node_gateway" }
  ]
}
```

`address` est une IPv4, une IPv6 ou un nom d’hôte. Un `port` numérique fait utiliser le TCP au lieu du ping. Les positions `x` et `y` sont des pixels du monde (entiers ou décimaux, négatifs compris), sans borne. Un câble est un `link` (`primary` ou `failover`) entre deux ports de nœuds. Les anciens `primaryParentId` / `secondaryParentId`, et l’ancien tableau `connections`, deviennent des `links` au premier chargement. Conteneurs et zones VLAN restent sur leurs nœuds. Les réglages SSH d’un nœud sont le port, l’utilisateur, le mode d’auth (`password` ou `key`), et le chemin de clé optionnel. Un secret enregistré n’apparaît que comme `sshSecret: { "type": "password" }` ou `"passphrase"`. Le secret lui-même n’est pas dans ce document.

Une sauvegarde est refusée si le JSON n’a pas de tableau `nodes` ni de `schemaVersion` supporté. Le nouveau fichier est écrit dans un temporaire du même dossier, puis renommé. Le fichier précédent est conservé en `config.json.bak`. L’import affiche le nombre de nœuds, de liens et la version, et demande confirmation avant de remplacer le document ouvert.

## Mises à jour

L’application vérifie une fois au démarrage, et à la demande par le bouton de la barre d’outils, le manifeste publié avec chaque release :

```
https://github.com/cehaho/Ptychozoon/releases/latest/download/latest.json
```

Ce fichier est écrit par `scripts/update-manifest.js`, à la fin du workflow de release, à partir des artefacts `updater-<cible>` signés que chaque système a produits. Il donne, pour chaque cible, l’URL du bundle et le contenu de son fichier `.sig` : `windows-x86_64-nsis`, `linux-x86_64-appimage`, `darwin-aarch64-app`, et la forme courte (`windows-x86_64`, etc.) que l’updater essaie en second.

Une mise à jour n’est acceptée que si sa signature correspond à `plugins.updater.pubkey` dans `src-tauri/tauri.conf.json`. La clé privée n’est pas dans le dépôt : `npm run build:release` la lit dans `TAURI_SIGNING_PRIVATE_KEY` (et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` si elle en a une), variables fournies par les secrets GitHub du même nom. Sans ce secret, `npm run build:release` échoue ; `npm run build`, qui ne produit pas d’artefacts de mise à jour, reste utilisable.

Seuls les paquets que l’updater sait remplacer se mettent à jour seuls : l’AppImage sous Linux, l’installeur NSIS sous Windows et le bundle `.app` sous macOS. Un `.deb`, un `.rpm` ou un `.msi` reçoit l’annonce mais doit être réinstallé à la main, et la fenêtre le dit au lieu de proposer l’installation. Le code est dans `src-tauri/src/updates.rs` (commandes `updates_check`, `updates_install`, `updates_restart`) et `renderer/js/app/updates.js` (modale et progression).

`test/update-manifest.test.js` couvre le manifeste : clés de cible, priorité de l’installeur NSIS sur le MSI, et fichiers ignorés.

## Paquets

- `@tauri-apps/cli` lance et empaquete la fenêtre
- `@xterm/xterm` et `@xterm/addon-fit` dessinent le terminal
- `eslint` et `prettier` (développement uniquement) vérifient et mettent en forme le JavaScript
- Le SSH est implémenté en Rust avec `russh`, pas un paquet Node

## Vérifications

```bash
npm test
```

Couvre la validation des hôtes, le document de topologie, la confirmation de sonde / lien actif, et le traitement des secrets (côté JS et Rust selon les modules).

Les règles écrites deux fois, en JS et en Rust, sont vérifiées sur les mêmes cas : `test/fixtures/probe-checks.json` (sondes), `test/fixtures/hosts.json` (hôtes, ports, plage de scan, commande `ping`) et `test/fixtures/topology.json` (lecture et migration du document, messages d’erreur). Chaque fichier est lu par un test `node --test` et par un test `cargo test` (`shared_fixtures`). Après un changement dans l’une des deux implémentations, ajouter le cas au fichier commun.

`test/canvas.test.js` couvre la géométrie du canevas, isolée dans `renderer/js/canvas.js` : magnétisme de la grille et positions négatives ou lointaines, zoom autour du curseur et pan, sélection rectangulaire, position des ports, tracé des liens (courbes de Bézier, étiquettes, style selon la sonde), mise en page automatique, bornes de la mini-carte et dessin sur un contexte 2D factice qui enregistre les appels.

`test/renderer-modules.test.js` vérifie la structure du renderer : pas de gestionnaire ni de script en ligne, CSP `script-src 'self'`, ordre de chargement des scripts, `admin.html` autonome, imports des modules résolus, et chargement de tous les modules sous Node.

```bash
npm run lint     # ESLint, Prettier (--check), cargo fmt --check, clippy -D warnings
npm run format   # réécrit le JS/CSS/JSON avec Prettier et le Rust avec cargo fmt
```

La configuration est dans `eslint.config.mjs` et `.prettierrc.json`. Prettier ne touche ni au HTML ni au Markdown.

La CI GitHub Actions (`.github/workflows/ci.yml`) exécute `npm run lint` puis `npm test` sur Ubuntu à chaque pull request et à chaque push sur `main`. Un second job, `MSRV (Rust 1.90)`, recompile tous les cibles avec Rust 1.90 pour vérifier le `rust-version` déclaré dans `src-tauri/Cargo.toml` (le premier job utilise `stable`, épinglée par `rust-toolchain.toml`).

### Avertissements `cargo audit` connus

Le job « Security audit » sort en succès : `src-tauri/Cargo.lock` ne contient aucune vulnérabilité. Six avertissements sont malgré tout listés. État amont relevé le 23 novembre 2026 avec `cargo tree -i`, les pages docs.rs et le RustSec Advisory Database : aucun n'est encore corrigeable par une simple mise à jour de `src-tauri/Cargo.toml`. Deux attendent une nouvelle version de `tao`/`muda` (donc de Tauri), trois une publication du store `keyring` et des plugins Tauri, un celle de `russh-util`. Les dates (plannings des flux, horodatages) passent par `jiff`, qui lit les dates sans décalage dans la zone système et résout l'heure d'été à la manière de `Disambiguation::Compatible` : l'instant le plus tôt dans le repli d'automne, un décalage vers l'avant dans le saut de printemps.

| Avis | Crate | Tiré par | Pourquoi il reste |
| --- | --- | --- | --- |
| RUSTSEC-2026-0543 (non maintenu) | `chrono` 0.4.45 | `russh-util` 0.52 ← `russh` (SSH) | notre code ne l'utilise plus (`jiff`) ; `russh-util` ne le tire que pour `cfg(target_arch = "wasm32")`, donc jamais compilé ici ; le correctif (remplacement par `web-time`, PR #825) est mergé sur `main` depuis le 21 novembre 2026 mais pas publié — la prochaine version de `russh-util` puis `cargo update` suffiront |
| RUSTSEC-2024-0370 (non maintenu) | `proc-macro-error` 1.0.4 | `glib-macros` ← `glib` 0.18 ← `gtk` 0.18 ← `muda`, `tao` | aucune version corrigée n'existe (crate abandonnée, « no patched versions ») ; uniquement à la compilation ; disparaîtra quand `tao` et `muda` passeront à `gtk` 0.19 |
| RUSTSEC-2026-0370 / 0371 / 0372 (non maintenus) | `zvariant`, `zbus_names`, `zvariant_derive` 5.15 | `zbus` 5.19 ← `secret-service` 5.2, `tauri-plugin-notification` 2.8.1, `tauri-plugin-opener` 2.7.3, `zbus-secret-service-keyring-store` 1.0.1 | les trois crates sont fusionnées dans `zbus` 6 ; `secret-service` 6.0.0 (22 novembre 2026) l'utilise déjà, mais `zbus-secret-service-keyring-store` 1.0.1 exige encore `secret-service ^5` et les deux plugins Tauri 2.x déclarent `zbus ^5` ; `notify-rust` tire déjà `zbus` 6 dans le même build, les deux majeures cohabitent |
| RUSTSEC-2024-0429 (unsound) | `glib` 0.18.5 | `gtk` 0.18 ← `muda`, `tao` | corrigé en `glib` 0.20 : `gtk` 0.19.0, toujours GTK 3, utilise `glib` 0.22 ; le blocage est `tao` 0.37.3 qui épingle `gtk ^0.18` (et `gtk` 0.19 exige Rust 1.92, au-dessus de notre MSRV 1.90) |

Les avertissements « non maintenu » et « unsound » ne font pas échouer `cargo audit` ; une vulnérabilité, elle, fait échouer la CI. Après une mise à jour de Tauri, relancer `cargo audit --file src-tauri/Cargo.lock` pour voir si l'un d'eux disparaît.

## Limites

- Le balayage de plage de la découverte reste IPv4 (base `a.b.c`, 1–254) : balayer un sous-réseau IPv6 (2^64 adresses) n’est pas faisable. En IPv6, la découverte ne voit que les hôtes déjà présents dans la table des voisins du système (ceux avec lesquels la machine a récemment échangé) ; l’ARP reste IPv4.
- Un nom d’hôte qui ne se résout qu’en IPv6 (AAAA seul) est pingé avec le `ping` par défaut ; sous macOS, ce `ping` est IPv4 seul et le nœud apparaît hors ligne. Saisissez l’adresse IPv6, ou définissez un port pour une sonde TCP.
- Le support IPv6 du ping, des sondes, du SSH et des tables de voisins n’est testé que par l’analyse des arguments et des sorties de commandes, pas sur un vrai réseau IPv6.
- Le canevas n’est testé que par sa géométrie. Le rendu DOM/SVG réel, les événements souris (glisser, déposer dans un conteneur, création de lien) et l’aspect visuel ne sont pas testés automatiquement.

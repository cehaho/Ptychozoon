//! UniFi devices and clients from a UniFi OS console, through the official
//! Network Integration API (`/proxy/network/integration/v1`, header
//! `X-API-KEY`).
//!
//! The API key is used for these requests only: it is never written to the
//! topology file nor to the keyring, and no error message repeats it.
//!
//! Requests: `GET /v1/info`, `GET /v1/sites`, then for the first site (or
//! the one named) `devices` (paged, 200 at a time), each device's details
//! (its `uplink.deviceId`), and `clients` (paged). The Integration API gives
//! no switch port numbers: when the console also accepts the key on the
//! older `/proxy/network/api/s/{site}/stat/device` and `stat/sta`, the port
//! numbers, link speeds and vendors are read there; when it refuses, the map
//! is built without them (`portsAvailable: false`). Redirects are not
//! followed.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{Value, json};

use crate::hosts::format_host_port;
use crate::proxmox::{Endpoint, parse_endpoint};

const DEFAULT_PORT: u16 = 443;
const PAGE: usize = 200;
const MAX_DEVICES: usize = 256;
const MAX_CLIENTS: usize = 2048;
const MAX_KEY: usize = 256;
const MAX_NAME: usize = 64;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

pub fn parse_key(key: &str) -> Result<String, String> {
    let key = key.trim();
    if key.is_empty() || key.len() > MAX_KEY || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(
            "Enter the API key created in UniFi (Settings > Control Plane > Integrations)"
                .to_string(),
        );
    }
    Ok(key.to_string())
}

/// `https://host:port/proxy/network`
pub fn api_base(endpoint: &Endpoint) -> String {
    format!(
        "https://{}/proxy/network",
        format_host_port(&endpoint.host, endpoint.port)
    )
}

/// An id or a site name that is safe to put in a URL path.
pub fn is_safe_segment(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A name that is safe to show and to copy into a node name.
fn clean_name(name: &str) -> String {
    let text: String = name
        .trim()
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    text.chars().take(MAX_NAME).collect()
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

/// `aa:bb:cc:dd:ee:ff`, or `None` for anything that is not a MAC.
pub fn normalize_mac(text: &str) -> Option<String> {
    let hex: String = text
        .chars()
        .filter(|character| !matches!(character, ':' | '-' | '.'))
        .collect();
    if hex.len() != 12 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let hex = hex.to_ascii_lowercase();
    Some(
        (0..6)
            .map(|index| &hex[index * 2..index * 2 + 2])
            .collect::<Vec<_>>()
            .join(":"),
    )
}

/// `{ "id", "reference" }` of each site; `reference` is the short name the
/// older API uses (`default`).
pub fn parse_sites(value: &Value) -> Vec<(String, String, String)> {
    let Some(list) = value.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|site| {
            let id = str_field(site, "id")?;
            if !is_safe_segment(id) {
                return None;
            }
            let reference = str_field(site, "internalReference")
                .filter(|text| is_safe_segment(text))
                .unwrap_or("")
                .to_string();
            let name = str_field(site, "name").map(clean_name).unwrap_or_default();
            Some((id.to_string(), reference, name))
        })
        .collect()
}

/// The site asked for (by name or short name, case ignored), else the first.
pub fn pick_site(
    sites: &[(String, String, String)],
    wanted: &str,
) -> Option<(String, String, String)> {
    let wanted = wanted.trim();
    if wanted.is_empty() {
        return sites.first().cloned();
    }
    sites
        .iter()
        .find(|(_, reference, name)| {
            name.eq_ignore_ascii_case(wanted) || reference.eq_ignore_ascii_case(wanted)
        })
        .cloned()
}

/// One page of a list: the entries and the total the API announces.
pub fn page(value: &Value) -> (Vec<Value>, usize) {
    let data = value
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let total = value
        .get("totalCount")
        .and_then(Value::as_u64)
        .map_or(data.len(), |total| total as usize);
    (data, total)
}

/// What a device is, from its `features`: `ap`, `switch`, or `other`. The
/// gateway is told apart later, from the older API or as the root of the
/// tree.
fn device_kind(device: &Value) -> &'static str {
    let names: Vec<String> = match device.get("features") {
        Some(Value::Array(list)) => list
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_ascii_lowercase)
            .collect(),
        Some(Value::Object(map)) => map.keys().map(|key| key.to_ascii_lowercase()).collect(),
        _ => Vec::new(),
    };
    if names.iter().any(|name| name == "accesspoint") {
        "ap"
    } else if names.iter().any(|name| name == "switching") {
        "switch"
    } else {
        "other"
    }
}

/// A device from the list, with the uplink from its details when known.
pub fn parse_device(device: &Value, details: Option<&Value>) -> Option<Value> {
    let id = str_field(device, "id").filter(|id| is_safe_segment(id))?;
    let uplink = details
        .and_then(|value| value.get("uplink"))
        .and_then(|uplink| str_field(uplink, "deviceId"))
        .filter(|id| is_safe_segment(id));
    Some(json!({
        "id": id,
        "name": str_field(device, "name").map(clean_name),
        "model": str_field(device, "model").map(clean_name),
        "mac": str_field(device, "macAddress").and_then(normalize_mac),
        "ip": str_field(device, "ipAddress"),
        "state": str_field(device, "state").unwrap_or("UNKNOWN"),
        "kind": device_kind(device),
        "uplinkDeviceId": uplink,
        "uplinkPort": Value::Null,
        "uplinkSpeedMbps": Value::Null,
    }))
}

pub fn parse_client(client: &Value) -> Option<Value> {
    let id = str_field(client, "id")?;
    let kind = str_field(client, "type")
        .unwrap_or("WIRED")
        .to_ascii_uppercase();
    let uplink = str_field(client, "uplinkDeviceId").filter(|id| is_safe_segment(id));
    Some(json!({
        "id": clean_name(id),
        "name": str_field(client, "name").map(clean_name),
        "mac": str_field(client, "macAddress").and_then(normalize_mac),
        "ip": str_field(client, "ipAddress"),
        "type": kind,
        "uplinkDeviceId": uplink,
        "uplinkPort": Value::Null,
        "guest": client
            .get("access")
            .and_then(|access| str_field(access, "type"))
            == Some("GUEST"),
    }))
}

/// From the older `stat/device`: per device MAC, its type (`ugw`, `udm`,
/// `usw`, `uap`…), the port of the parent it is plugged into and the speed.
pub fn legacy_devices(value: &Value) -> HashMap<String, (String, Option<u64>, Option<u64>)> {
    let mut found = HashMap::new();
    for entry in value
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(mac) = str_field(entry, "mac").and_then(normalize_mac) else {
            continue;
        };
        let kind = str_field(entry, "type").unwrap_or("").to_ascii_lowercase();
        let uplink = entry.get("uplink");
        let port = uplink
            .and_then(|uplink| uplink.get("uplink_remote_port"))
            .and_then(Value::as_u64);
        let speed = uplink
            .and_then(|uplink| uplink.get("speed"))
            .and_then(Value::as_u64);
        found.insert(mac, (kind, port, speed));
    }
    found
}

/// From the older `stat/sta`: per client MAC, the switch port of a wired
/// client and the vendor (`oui`).
pub fn legacy_clients(value: &Value) -> HashMap<String, (Option<u64>, Option<String>)> {
    let mut found = HashMap::new();
    for entry in value
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(mac) = str_field(entry, "mac").and_then(normalize_mac) else {
            continue;
        };
        let wired = entry.get("is_wired").and_then(Value::as_bool) == Some(true);
        let port = if wired {
            entry.get("sw_port").and_then(Value::as_u64)
        } else {
            None
        };
        let vendor = str_field(entry, "oui").map(clean_name);
        found.insert(mac, (port, vendor));
    }
    found
}

/// Adds what the older API knows to the devices and clients, and marks the
/// gateway: the device the older API calls `ugw`/`udm`/`uxg`/`ucg`, else
/// the one device with no uplink when it is not an access point.
pub fn merge(
    devices: &mut [Value],
    clients: &mut [Value],
    legacy_devices: &HashMap<String, (String, Option<u64>, Option<u64>)>,
    legacy_clients: &HashMap<String, (Option<u64>, Option<String>)>,
) {
    let mut gateway_found = false;
    for device in devices.iter_mut() {
        let Some(mac) = device
            .get("mac")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            continue;
        };
        if let Some((kind, port, speed)) = legacy_devices.get(&mac) {
            if ["ugw", "udm", "uxg", "ucg"].contains(&kind.as_str()) {
                device["kind"] = json!("gateway");
                gateway_found = true;
            }
            if let Some(port) = port {
                device["uplinkPort"] = json!(port);
            }
            if let Some(speed) = speed {
                device["uplinkSpeedMbps"] = json!(speed);
            }
        }
    }
    if !gateway_found {
        let roots: Vec<usize> = devices
            .iter()
            .enumerate()
            .filter(|(_, device)| {
                device["uplinkDeviceId"].is_null() && device["kind"] != json!("ap")
            })
            .map(|(index, _)| index)
            .collect();
        if roots.len() == 1 {
            devices[roots[0]]["kind"] = json!("gateway");
        }
    }
    for client in clients.iter_mut() {
        let Some(mac) = client
            .get("mac")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            continue;
        };
        if let Some((port, vendor)) = legacy_clients.get(&mac) {
            if let Some(port) = port {
                client["uplinkPort"] = json!(port);
            }
            if let Some(vendor) = vendor {
                client["vendor"] = json!(vendor);
            }
        }
    }
}

fn client(insecure_tls: bool) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(REQUEST_TIMEOUT)
        .user_agent("ptychozoon-unifi")
        .tls_danger_accept_invalid_certs(insecure_tls)
        .build()
        .map_err(|_| "The API client could not be built".to_string())
}

async fn get(client: &reqwest::Client, url: &str, key: &str) -> Result<Value, &'static str> {
    let response = client
        .get(url)
        .header("X-API-KEY", key)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(request_failure)?;
    let status = response.status().as_u16();
    if matches!(status, 401 | 403) {
        return Err("Authentication failed: check the API key");
    }
    if status == 404 {
        return Err(
            "No UniFi Network API here: enter the address of the UniFi OS console (Network 9.1 or later)",
        );
    }
    if !response.status().is_success() {
        return Err("The UniFi API refused the request");
    }
    let body = response
        .bytes()
        .await
        .map_err(|_| "The UniFi API returned an unexpected answer")?;
    serde_json::from_slice::<Value>(&body)
        .map_err(|_| "The UniFi API returned an unexpected answer")
}

fn request_failure(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "The UniFi console did not answer in time";
    }
    let text = error.to_string().to_ascii_lowercase();
    if text.contains("certificate") || text.contains("tls") {
        return "The certificate was rejected: accept the self-signed certificate to continue";
    }
    "The UniFi console could not be reached"
}

/// Every entry of a paged list, up to `max`.
async fn all(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    max: usize,
) -> Result<Vec<Value>, &'static str> {
    let mut entries = Vec::new();
    loop {
        let value = get(
            client,
            &format!("{url}?offset={}&limit={PAGE}", entries.len()),
            key,
        )
        .await?;
        let (data, total) = page(&value);
        let empty = data.is_empty();
        entries.extend(data);
        if empty || entries.len() >= total.min(max) {
            break;
        }
    }
    entries.truncate(max);
    Ok(entries)
}

/// `{ "success": true, "version": "9.3.45", "site": "Default",
///    "devices": […], "clients": […], "portsAvailable": true }`, or
/// `{ "success": false, "error": "…" }`. The key is never part of the answer.
pub async fn discover(
    address: String,
    port: Option<u16>,
    api_key: String,
    site: Option<String>,
    insecure_tls: Option<bool>,
) -> Value {
    let endpoint = match parse_endpoint(
        &address,
        Some(port.unwrap_or(DEFAULT_PORT)),
        insecure_tls.unwrap_or(true),
    ) {
        Ok(endpoint) => endpoint,
        Err(error) => return failed(error),
    };
    let key = match parse_key(&api_key) {
        Ok(key) => key,
        Err(error) => return failed(error),
    };
    let client = match client(endpoint.insecure_tls) {
        Ok(client) => client,
        Err(error) => return failed(error),
    };
    let base = api_base(&endpoint);
    let integration = format!("{base}/integration/v1");

    let info = match get(&client, &format!("{integration}/info"), &key).await {
        Ok(value) => value,
        Err(error) => return failed(error.to_string()),
    };
    let sites = match get(&client, &format!("{integration}/sites?limit={PAGE}"), &key).await {
        Ok(value) => parse_sites(&value),
        Err(error) => return failed(error.to_string()),
    };
    let Some((site_id, reference, site_name)) = pick_site(&sites, site.as_deref().unwrap_or(""))
    else {
        return failed(if sites.is_empty() {
            "The console has no UniFi Network site".to_string()
        } else {
            "No site has that name".to_string()
        });
    };

    let site_url = format!("{integration}/sites/{site_id}");
    let listed = match all(&client, &format!("{site_url}/devices"), &key, MAX_DEVICES).await {
        Ok(list) => list,
        Err(error) => return failed(error.to_string()),
    };
    let mut devices = Vec::new();
    for device in &listed {
        let details = match str_field(device, "id").filter(|id| is_safe_segment(id)) {
            Some(id) => get(&client, &format!("{site_url}/devices/{id}"), &key)
                .await
                .ok(),
            None => None,
        };
        if let Some(parsed) = parse_device(device, details.as_ref()) {
            devices.push(parsed);
        }
    }
    let mut clients: Vec<Value> =
        match all(&client, &format!("{site_url}/clients"), &key, MAX_CLIENTS).await {
            Ok(list) => list.iter().filter_map(parse_client).collect(),
            Err(error) => return failed(error.to_string()),
        };

    // Port numbers, speeds and vendors, when the older API takes the key.
    let mut ports_available = false;
    let (mut old_devices, mut old_clients) = (HashMap::new(), HashMap::new());
    if !reference.is_empty() {
        let legacy = format!("{base}/api/s/{reference}");
        if let Ok(value) = get(&client, &format!("{legacy}/stat/device"), &key).await {
            old_devices = legacy_devices(&value);
            ports_available = true;
        }
        if let Ok(value) = get(&client, &format!("{legacy}/stat/sta"), &key).await {
            old_clients = legacy_clients(&value);
        }
    }
    merge(&mut devices, &mut clients, &old_devices, &old_clients);

    json!({
        "success": true,
        "version": str_field(&info, "applicationVersion"),
        "site": site_name,
        "devices": devices,
        "clients": clients,
        "portsAvailable": ports_available,
    })
}

fn failed(message: String) -> Value {
    json!({ "success": false, "error": message })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_endpoint_defaults_to_https_443() {
        let endpoint = parse_endpoint("192.168.1.1", Some(DEFAULT_PORT), true).unwrap();
        assert_eq!(api_base(&endpoint), "https://192.168.1.1:443/proxy/network");
        let other = parse_endpoint("https://udm.lan:8443/", Some(DEFAULT_PORT), true).unwrap();
        assert_eq!(api_base(&other), "https://udm.lan:8443/proxy/network");
    }

    #[test]
    fn the_key_is_required_and_printable() {
        assert_eq!(parse_key("  abc-DEF_123 ").unwrap(), "abc-DEF_123");
        assert!(parse_key("").is_err());
        assert!(parse_key("a b").is_err());
        assert!(parse_key("a\nb").is_err());
        assert!(parse_key(&"x".repeat(300)).is_err());
    }

    #[test]
    fn ids_cannot_escape_the_url() {
        assert!(is_safe_segment("88f7af54-98f8-306a-a1c7-c9349722b1f6"));
        assert!(is_safe_segment("default"));
        assert!(!is_safe_segment("../stat"));
        assert!(!is_safe_segment("a/b"));
        assert!(!is_safe_segment("a?b"));
        assert!(!is_safe_segment(""));
    }

    #[test]
    fn macs_are_normalized() {
        assert_eq!(
            normalize_mac("74:83:C2:AA:BB:CC").unwrap(),
            "74:83:c2:aa:bb:cc"
        );
        assert_eq!(
            normalize_mac("7483.c2aa.bbcc").unwrap(),
            "74:83:c2:aa:bb:cc"
        );
        assert!(normalize_mac("74:83:c2").is_none());
        assert!(normalize_mac("zz:83:c2:aa:bb:cc").is_none());
    }

    #[test]
    fn sites_are_picked_by_name_or_the_first() {
        let sites = parse_sites(&json!({ "data": [
            { "id": "s-1", "internalReference": "default", "name": "Default" },
            { "id": "s-2", "internalReference": "lab", "name": "Lab" },
            { "id": "../x", "internalReference": "bad", "name": "Bad" },
            { "id": "s-3", "internalReference": "a/b", "name": "Odd" }
        ] }));
        assert_eq!(sites.len(), 3);
        assert_eq!(sites[2].1, "");
        assert_eq!(pick_site(&sites, "").unwrap().0, "s-1");
        assert_eq!(pick_site(&sites, "LAB").unwrap().0, "s-2");
        assert!(pick_site(&sites, "nope").is_none());
    }

    #[test]
    fn a_page_announces_its_total() {
        let (data, total) = page(&json!({ "offset": 0, "limit": 2, "count": 2,
            "totalCount": 5, "data": [1, 2] }));
        assert_eq!(data.len(), 2);
        assert_eq!(total, 5);
        let (data, total) = page(&json!({ "data": [1] }));
        assert_eq!((data.len(), total), (1, 1));
    }

    #[test]
    fn devices_carry_kind_and_uplink() {
        let listed = json!({ "id": "sw-1", "name": " USW\u{7} Lite ", "model": "USL8LP",
            "macAddress": "74:83:C2:00:00:02", "ipAddress": "192.168.1.2",
            "state": "ONLINE", "features": ["switching"], "interfaces": ["ports"] });
        let details = json!({ "uplink": { "deviceId": "gw-1" } });
        let device = parse_device(&listed, Some(&details)).unwrap();
        assert_eq!(device["name"], "USW Lite");
        assert_eq!(device["mac"], "74:83:c2:00:00:02");
        assert_eq!(device["kind"], "switch");
        assert_eq!(device["uplinkDeviceId"], "gw-1");

        let ap = json!({ "id": "ap-1", "features": { "accessPoint": {} } });
        assert_eq!(parse_device(&ap, None).unwrap()["kind"], "ap");
        assert!(parse_device(&ap, None).unwrap()["uplinkDeviceId"].is_null());
        assert!(parse_device(&json!({ "id": "a/b" }), None).is_none());
        let bad_uplink = json!({ "uplink": { "deviceId": "../x" } });
        assert!(parse_device(&ap, Some(&bad_uplink)).unwrap()["uplinkDeviceId"].is_null());
    }

    #[test]
    fn clients_carry_type_and_uplink() {
        let client = parse_client(&json!({ "id": "c-1", "type": "WIRELESS", "name": "Pixel",
            "macAddress": "3A-11-22-33-44-55", "ipAddress": "192.168.1.50",
            "uplinkDeviceId": "ap-1", "access": { "type": "GUEST" } }))
        .unwrap();
        assert_eq!(client["type"], "WIRELESS");
        assert_eq!(client["mac"], "3a:11:22:33:44:55");
        assert_eq!(client["uplinkDeviceId"], "ap-1");
        assert_eq!(client["guest"], true);
        assert!(parse_client(&json!({ "name": "no id" })).is_none());
    }

    #[test]
    fn the_older_api_adds_ports_speeds_vendors_and_the_gateway() {
        let mut devices = vec![
            parse_device(&json!({ "id": "gw", "macAddress": "74:83:c2:00:00:01",
                "features": ["switching"] }), None)
            .unwrap(),
            parse_device(
                &json!({ "id": "sw", "macAddress": "74:83:c2:00:00:02", "features": ["switching"] }),
                Some(&json!({ "uplink": { "deviceId": "gw" } })),
            )
            .unwrap(),
        ];
        let mut clients = vec![
            parse_client(
                &json!({ "id": "c", "type": "WIRED", "macAddress": "00:11:32:aa:bb:cc",
                "uplinkDeviceId": "sw" }),
            )
            .unwrap(),
        ];
        let old_devices = legacy_devices(&json!({ "data": [
            { "mac": "74:83:C2:00:00:01", "type": "udm" },
            { "mac": "74:83:c2:00:00:02", "type": "usw",
              "uplink": { "uplink_remote_port": 4, "speed": 1000 } }
        ] }));
        let old_clients = legacy_clients(&json!({ "data": [
            { "mac": "00:11:32:aa:bb:cc", "is_wired": true, "sw_port": 7, "oui": "Synology" },
            { "mac": "3a:11:22:33:44:55", "is_wired": false, "sw_port": 9 }
        ] }));
        assert_eq!(old_clients["3a:11:22:33:44:55"].0, None);
        merge(&mut devices, &mut clients, &old_devices, &old_clients);
        assert_eq!(devices[0]["kind"], "gateway");
        assert_eq!(devices[1]["kind"], "switch");
        assert_eq!(devices[1]["uplinkPort"], 4);
        assert_eq!(devices[1]["uplinkSpeedMbps"], 1000);
        assert_eq!(clients[0]["uplinkPort"], 7);
        assert_eq!(clients[0]["vendor"], "Synology");
    }

    #[test]
    fn without_the_older_api_the_single_root_is_the_gateway() {
        let mut devices = vec![
            parse_device(&json!({ "id": "gw", "features": ["switching"] }), None).unwrap(),
            parse_device(
                &json!({ "id": "ap", "features": ["accessPoint"] }),
                Some(&json!({ "uplink": { "deviceId": "gw" } })),
            )
            .unwrap(),
        ];
        merge(&mut devices, &mut [], &HashMap::new(), &HashMap::new());
        assert_eq!(devices[0]["kind"], "gateway");
        assert_eq!(devices[1]["kind"], "ap");
    }
}

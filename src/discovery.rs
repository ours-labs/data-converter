use serde_json::{Value, json};

// Fixed, read-only listener inventory. No DB credentials or user-supplied shell text.
const PROBE: &str = r#"cat >/dev/null; if command -v ss >/dev/null 2>&1; then ss -H -lntp 2>/dev/null | head -64 | awk 'BEGIN {printf "{\"available\":true,\"candidates\":["; sep=""} {n=split($4,a,":"); p=a[n]; if(p !~ /^[0-9]+$/ || p<1 || p>65535) next; t="unknown"; if($0 ~ /postgres/) t="postgres"; else if($0 ~ /mysqld/) t="mysql"; printf "%s{\"port\":%d,\"db_type\":\"%s\"}",sep,p,t; sep=","} END {print "]}"}'; else printf '{"available":false,"candidates":[]}'; fi"#;

pub(crate) fn query(profile: &Value) -> crate::Result<Value> {
    let mut command = crate::ssh_base(profile)?;
    command
        .arg(profile["ssh_host"].as_str().ok_or("ssh_host missing")?)
        .arg(PROBE);
    let result = crate::query_command(&json!({}), command)?;
    let mut candidates = Vec::new();
    for row in result["candidates"]
        .as_array()
        .ok_or("Invalid discovery response")?
        .iter()
        .take(64)
    {
        let Some(port) = row["port"].as_u64().filter(|p| (1..=65535).contains(p)) else {
            continue;
        };
        let kind = match row["db_type"].as_str() {
            Some("postgres") => "postgres",
            Some("mysql") => "mysql",
            _ => "unknown",
        };
        let item = json!({"host":"127.0.0.1","port":port,"db_type":kind});
        if !candidates.contains(&item) {
            candidates.push(item);
        }
    }
    Ok(json!({"available":result["available"]==true,"candidates":candidates}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inventory_is_fixed_bounded_and_read_only() {
        assert!(PROBE.contains("head -64"));
        assert!(!PROBE.contains("password"));
        assert!(!PROBE.contains("sudo"));
        assert!(PROBE.contains("ss -H -lntp"));
    }

    #[test]
    #[ignore = "requires explicit read-only SSH test profile"]
    fn real_server_discovery_without_db_credentials() {
        let path = std::env::var("ODC_MYSQL_TEST_PROFILE").unwrap();
        let source: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let profile = json!({"ssh_host":source["ssh_host"],"action":"servers"});
        let result = crate::query(&profile).unwrap();
        assert_eq!(result["available"], true);
        assert!(
            result["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["port"] == 53306)
        );
        assert!(!result.to_string().contains("password"));
    }
}

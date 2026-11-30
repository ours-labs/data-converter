//! MySQL 8.4 over verified TLS inside an OpenSSH stdio forward.
use crate::{DatabaseCsv, ReceivedCsv, Result, database_error as failure, database_operation};
use mysql_async::{
    Conn, OptsBuilder, QueryResult, Row, SslOpts, TextProtocol, Value as Cell, prelude::Queryable,
};
use serde_json::{Value, json};
use std::{
    io::Read,
    path::Path,
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{process::Child, runtime::Runtime};

fn db_error(e: mysql_async::Error) -> Box<dyn std::error::Error> {
    let code = match e {
        mysql_async::Error::Server(e) => e.code,
        _ => 0,
    };
    failure(
        if code == 1045 {
            "ODC-DB-002"
        } else {
            "ODC-DB-001"
        },
        &format!("MySQL operation failed; code={code}"),
    )
}
fn text<'a>(p: &'a Value, key: &str, default: &'a str) -> &'a str {
    p[key].as_str().unwrap_or(default)
}
fn identifier(s: &str) -> Result<String> {
    if s.is_empty() || s.contains('\0') {
        return Err(failure("ODC-CONFIG-001", "Invalid SQL identifier"));
    }
    Ok(format!("`{}`", s.replace('`', "``")))
}
// Hex literals are independent of SQL mode and cannot introduce SQL syntax.
fn literal(s: &str) -> String {
    format!(
        "CONVERT(X'{}' USING utf8mb4)",
        s.as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}
fn database(p: &Value) -> &str {
    p["database_name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(text(&p["_database"], "dbname", ""))
}
fn selection(p: &Value) -> Result<(String, String)> {
    let db = database(p);
    if p["schema"]
        .as_str()
        .is_some_and(|s| !s.is_empty() && s != db)
    {
        return Err(failure(
            "ODC-CONFIG-001",
            "MySQL schema must match selected database",
        ));
    }
    let table = format!("{}.{}", identifier(db)?, identifier(text(p, "table", ""))?);
    let cols = match p["columns"].as_array() {
        Some(a) => a
            .iter()
            .map(|v| identifier(v.as_str().unwrap_or("")))
            .collect::<Result<Vec<_>>>()?
            .join(","),
        None => "*".into(),
    };
    let mut conditions = Vec::new();
    for (k, op) in [("start", ">="), ("end", "<")] {
        if let Some(v) = p[k].as_str().filter(|v| !v.is_empty()) {
            conditions.push(format!(
                "{} {op} {}",
                identifier(text(p, "time_column", ""))?,
                literal(v)
            ));
        }
    }
    let predicate = if conditions.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", conditions.join(" AND "))
    };
    Ok((
        format!("SELECT {cols} FROM {table}{predicate}"),
        format!("SELECT COUNT(*) FROM {table}{predicate}"),
    ))
}
type DisplayRows = (Vec<String>, Vec<Vec<Option<String>>>);
struct Session {
    rt: Runtime,
    conn: Conn,
    child: Child,
    bridge: tokio::task::JoinHandle<()>,
    cancel: Arc<AtomicBool>,
    limit: Duration,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.bridge.abort();
        let _ = self.child.start_kill();
        let _ = self.rt.block_on(async {
            tokio::time::timeout(Duration::from_secs(3), self.child.wait()).await
        });
    }
}
impl Session {
    fn open(p: &Value, cancel: Arc<AtomicBool>) -> Result<Self> {
        Self::open_verified(p, cancel, None)
    }
    fn open_verified(p: &Value, cancel: Arc<AtomicBool>, tls_name: Option<&str>) -> Result<Self> {
        let d = &p["_database"];
        let host = text(d, "host", "127.0.0.1");
        let port = d["port"].as_u64().unwrap_or(3306);
        let ms = p["timeout_ms"].as_u64().unwrap_or(300000);
        if (d.get("port").is_some() && d["port"].as_u64().is_none())
            || (p.get("timeout_ms").is_some() && p["timeout_ms"].as_u64().is_none())
            || !d.is_object()
            || text(d, "user", "").is_empty()
            || host.is_empty()
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-:%".contains(&b))
            || !(1..=65535).contains(&port)
            || !(1..=3600000).contains(&ms)
        {
            return Err(failure(
                "ODC-CONFIG-001",
                "Invalid MySQL connection settings",
            ));
        }
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?;
        let (conn, child, bridge) = rt.block_on(database_operation(
            async {
                let listener =
                    tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
                let local_port = listener.local_addr()?.port();
                let mut base = crate::ssh_base(p)?;
                base.args(["-W", &format!("[{host}]:{port}")])
                    .arg(text(p, "ssh_host", ""));
                let mut cmd = tokio::process::Command::from(base);
                cmd.kill_on_drop(true)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                let mut child = cmd
                    .spawn()
                    .map_err(|_| failure("ODC-SSH-001", "Unable to start OpenSSH forwarding"))?;
                let mut input = child.stdin.take().ok_or("SSH stdin missing")?;
                let mut output = child.stdout.take().ok_or("SSH stdout missing")?;
                let mut ssl = SslOpts::default();
                if let Some(ca) = d["tls_ca"].as_str().filter(|s| !s.is_empty()) {
                    if std::fs::metadata(ca)
                        .map_err(|_| failure("ODC-CONFIG-001", "Unable to read TLS CA"))?
                        .len()
                        > 1024 * 1024
                    {
                        return Err(failure("ODC-CONFIG-001", "TLS CA file exceeds limit"));
                    }
                    let cert = std::fs::read(ca)
                        .map_err(|_| failure("ODC-CONFIG-001", "Unable to read TLS CA"))?;
                    if cert.len() > 1024 * 1024 {
                        return Err(failure("ODC-CONFIG-001", "TLS CA file exceeds limit"));
                    }
                    ssl = ssl
                        .with_root_certs(vec![cert.into()])
                        .with_disable_built_in_roots(true);
                }
                let db = database(p);
                let opts = OptsBuilder::default()
                    .ip_or_hostname(tls_name.unwrap_or(host))
                    .tcp_port(local_port)
                    .resolved_ips(Some(vec![std::net::Ipv4Addr::LOCALHOST.into()]))
                    .prefer_socket(false)
                    .user(Some(text(d, "user", "")))
                    .pass(Some(text(d, "password", "")))
                    .db_name(if db.is_empty() { None } else { Some(db) })
                    .ssl_opts(Some(ssl));
                // Accept one loopback connection only. TLS still verifies the remote DB hostname.
                let bridge = tokio::spawn(async move {
                    if let Ok((socket, _)) = listener.accept().await {
                        drop(listener);
                        let (mut read, mut write) = socket.into_split();
                        let _ = tokio::try_join!(
                            tokio::io::copy(&mut read, &mut input),
                            tokio::io::copy(&mut output, &mut write)
                        );
                    }
                });
                match Conn::new(opts).await {
                    Ok(conn) => Ok((conn, child, bridge)),
                    Err(e) => {
                        bridge.abort();
                        Err(db_error(e))
                    }
                }
            },
            &cancel,
            Duration::from_secs(30),
        ))?;
        let mut s = Self {
            rt,
            conn,
            child,
            bridge,
            cancel,
            limit: Duration::from_millis(ms),
        };
        let version = s.rows("SELECT VERSION()")?.1[0][0]
            .clone()
            .unwrap_or_default();
        if !version.starts_with("8.4.") || version.contains("MariaDB") {
            return Err(failure("ODC-DB-001", "Only MySQL 8.4 is supported"));
        }
        for sql in [
            "SET NAMES utf8mb4",
            "SET SESSION time_zone='+00:00'",
            "SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ",
            "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY",
        ] {
            s.execute(sql)?;
        }
        for key in ["start", "end"] {
            if let Some(value) = p[key].as_str().filter(|v| !v.is_empty()) {
                let sql = format!("SELECT CAST({} AS DATETIME(6)) IS NOT NULL", literal(value));
                if s.rows(&sql)?.1[0][0].as_deref() != Some("1") {
                    return Err(failure("ODC-CONFIG-001", "Invalid date/time boundary"));
                }
            }
        }
        if let (Some(a), Some(b)) = (p["start"].as_str(), p["end"].as_str()) {
            let sql = format!(
                "SELECT CAST({} AS DATETIME(6)) < CAST({} AS DATETIME(6))",
                literal(a),
                literal(b)
            );
            if s.rows(&sql)?.1[0][0].as_deref() != Some("1") {
                return Err(failure("ODC-CONFIG-001", "Start must precede end"));
            }
        }
        Ok(s)
    }
    fn execute(&mut self, sql: &str) -> Result<()> {
        self.rt.block_on(database_operation(
            async { self.conn.query_drop(sql).await.map_err(db_error) },
            &self.cancel,
            self.limit,
        ))
    }
    fn rows(&mut self, sql: &str) -> Result<DisplayRows> {
        self.display_rows(sql, None)
    }
    // Read metadata only, then limit every field on the server before receiving rows.
    fn preview_select(&mut self, select: &str) -> Result<String> {
        let columns = self.rt.block_on(database_operation(
            async {
                let result = self
                    .conn
                    .query_iter(format!("{select} LIMIT 0"))
                    .await
                    .map_err(db_error)?;
                let columns = result.columns_ref().to_vec();
                result.drop_result().await.map_err(db_error)?;
                Ok(columns)
            },
            &self.cancel,
            self.limit,
        ))?;
        if columns.is_empty() || columns.len() > 256 {
            return Err(failure("ODC-DB-001", "Invalid preview column count"));
        }
        let fields = columns
            .iter()
            .map(|c| {
                let name = identifier(&c.name_str())?;
                let binary = c.character_set() == 63
                    && matches!(
                        c.column_type(),
                        mysql_async::consts::ColumnType::MYSQL_TYPE_STRING
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_VAR_STRING
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_VARCHAR
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_BLOB
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_TINY_BLOB
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_MEDIUM_BLOB
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_LONG_BLOB
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_BIT
                            | mysql_async::consts::ColumnType::MYSQL_TYPE_GEOMETRY
                    );
                Ok(format!("{} AS {name}", preview_expression(&name, binary)))
            })
            .collect::<Result<Vec<_>>>()?
            .join(",");
        Ok(format!(
            "SELECT {fields} FROM ({select}) AS odc_preview LIMIT 10"
        ))
    }
    fn display_rows(&mut self, sql: &str, cell_limit: Option<usize>) -> Result<DisplayRows> {
        self.rt.block_on(database_operation(
            async {
                let mut result = self.conn.query_iter(sql).await.map_err(db_error)?;
                let columns = result
                    .columns_ref()
                    .iter()
                    .map(|c| c.name_str().into_owned())
                    .collect::<Vec<_>>();
                if columns.len() > 256 {
                    return Err(failure("ODC-DB-001", "Too many columns"));
                }
                let mut rows = Vec::new();
                let mut size = 0;
                while let Some(row) = result.next().await.map_err(db_error)? {
                    let mut values = values(row)?;
                    if let Some(limit) = cell_limit {
                        for cell in values.iter_mut().flatten() {
                            if cell.chars().count() > limit {
                                *cell = cell.chars().take(limit).collect::<String>() + "…";
                            }
                        }
                    }
                    size += values.iter().flatten().map(String::len).sum::<usize>();
                    if size > 4 * 1024 * 1024 || rows.len() >= 20000 {
                        return Err(failure("ODC-DB-001", "Query result exceeds display limit"));
                    }
                    rows.push(values);
                }
                Ok((columns, rows))
            },
            &self.cancel,
            self.limit,
        ))
    }
    fn sample(&mut self, select: &str) -> Result<(u64, u64, u64)> {
        self.rt.block_on(database_operation(
            async {
                let mut result = self
                    .conn
                    .query_iter(format!("{select} LIMIT 1000"))
                    .await
                    .map_err(db_error)?;
                let names = result
                    .columns_ref()
                    .iter()
                    .map(|c| Some(c.name_str().into_owned()))
                    .collect::<Vec<_>>();
                if names.len() > 256 {
                    return Err(failure("ODC-DB-001", "Too many columns"));
                }
                let header = record(&names).len() as u64;
                let mut count = 0;
                let mut bytes = 0;
                while let Some(row) = result.next().await.map_err(db_error)? {
                    bytes += record(&values(row)?).len() as u64;
                    count += 1;
                }
                Ok((header, bytes, count))
            },
            &self.cancel,
            self.limit,
        ))
    }
    fn check_table(&mut self, p: &Value) -> Result<()> {
        let sql = format!(
            "SELECT ENGINE FROM information_schema.tables WHERE TABLE_SCHEMA={} AND TABLE_NAME={} AND TABLE_TYPE='BASE TABLE'",
            literal(database(p)),
            literal(text(p, "table", ""))
        );
        let rows = self.rows(&sql)?.1;
        if rows.first().and_then(|r| r[0].as_deref()) != Some("InnoDB") {
            return Err(failure("ODC-DB-001", "Select an InnoDB base table"));
        }
        Ok(())
    }
}
fn preview_expression(value: &str, binary: bool) -> String {
    if binary {
        // Bound bytes before HEX expansion. 1026 characters include a truncation sentinel.
        format!("CONVERT(CONCAT('0x',LOWER(HEX(LEFT({value},512)))) USING utf8mb4)")
    } else {
        // One extra character lets the display distinguish exact-boundary values.
        format!("LEFT(CONVERT({value} USING utf8mb4),1025)")
    }
}
fn values(row: Row) -> Result<Vec<Option<String>>> {
    row.columns_ref()
        .iter()
        .zip((0..row.len()).map(|i| row.as_ref(i)))
        .map(|(c, v)| {
            let v = v.ok_or("Missing MySQL value")?;
            let value = match v {
                Cell::NULL => return Ok(None),
                Cell::Bytes(bytes) => {
                    use mysql_async::consts::ColumnType::*;
                    if c.character_set() == 63
                        && matches!(
                            c.column_type(),
                            MYSQL_TYPE_STRING
                                | MYSQL_TYPE_VAR_STRING
                                | MYSQL_TYPE_VARCHAR
                                | MYSQL_TYPE_BLOB
                                | MYSQL_TYPE_TINY_BLOB
                                | MYSQL_TYPE_MEDIUM_BLOB
                                | MYSQL_TYPE_LONG_BLOB
                                | MYSQL_TYPE_BIT
                                | MYSQL_TYPE_GEOMETRY
                        )
                    {
                        format!(
                            "0x{}",
                            bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
                        )
                    } else {
                        String::from_utf8(bytes.clone())
                            .map_err(|_| failure("ODC-DB-001", "Invalid UTF-8 value"))?
                    }
                }
                Cell::Int(n) => n.to_string(),
                Cell::UInt(n) => n.to_string(),
                Cell::Float(n) => n.to_string(),
                Cell::Double(n) => n.to_string(),
                Cell::Date(y, m, d, h, i, s, u) => {
                    format!("{y:04}-{m:02}-{d:02} {h:02}:{i:02}:{s:02}.{u:06}")
                }
                Cell::Time(negative, days, h, m, s, u) => format!(
                    "{}{hours:02}:{m:02}:{s:02}.{u:06}",
                    if *negative { "-" } else { "" },
                    hours = days * 24 + u32::from(*h)
                ),
            };
            Ok(Some(value))
        })
        .collect()
}
fn record(values: &[Option<String>]) -> Vec<u8> {
    let mut out = Vec::new();
    for (i, v) in values.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        if let Some(v) = v {
            let quote = v.is_empty() || v.bytes().any(|b| b",\r\n\"".contains(&b));
            if quote {
                out.push(b'"');
            }
            for b in v.bytes() {
                out.push(b);
                if quote && b == b'"' {
                    out.push(b'"');
                }
            }
            if quote {
                out.push(b'"');
            }
        }
    }
    out.push(b'\n');
    out
}
struct CopyReader<'a, 't> {
    rt: &'a Runtime,
    stream: QueryResult<'a, 't, TextProtocol>,
    cancel: &'a AtomicBool,
    limit: Duration,
    chunk: Vec<u8>,
    offset: usize,
    received: ReceivedCsv<'a>,
}
impl Read for CopyReader<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("ODC-CANCEL-001: Cancelled"));
        }
        if self.offset == self.chunk.len() {
            let row = self
                .rt
                .block_on(database_operation(
                    async { self.stream.next().await.map_err(db_error) },
                    self.cancel,
                    self.limit,
                ))
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            match row {
                Some(row) => {
                    self.chunk =
                        record(&values(row).map_err(|e| std::io::Error::other(e.to_string()))?);
                    self.offset = 0;
                }
                None => return Ok(0),
            }
        }
        let n = buf.len().min(self.chunk.len() - self.offset);
        buf[..n].copy_from_slice(&self.chunk[self.offset..self.offset + n]);
        self.offset += n;
        self.received.record(&buf[..n]);
        Ok(n)
    }
}
pub fn query(p: &Value) -> Result<Value> {
    let mut s = Session::open(p, Arc::new(AtomicBool::new(false)))?;
    let result=match text(p,"action",""){
        "databases"=>json!({"names":s.rows("SHOW DATABASES")?.1.into_iter().filter_map(|r|r[0].clone()).filter(|n|!matches!(n.as_str(),"information_schema"|"performance_schema"|"mysql"|"sys")).collect::<Vec<_>>(),"current":database(p)}),
        "list"=>json!(s.rows(&format!("SELECT c.TABLE_SCHEMA,c.TABLE_NAME,c.COLUMN_NAME,c.DATA_TYPE FROM information_schema.columns c JOIN information_schema.tables t ON c.TABLE_SCHEMA=t.TABLE_SCHEMA AND c.TABLE_NAME=t.TABLE_NAME WHERE c.TABLE_SCHEMA={} AND t.ENGINE='InnoDB' AND t.TABLE_TYPE='BASE TABLE' ORDER BY c.TABLE_SCHEMA,c.TABLE_NAME,c.ORDINAL_POSITION",literal(database(p))))?.1),
        "preview"|"estimate"=>{s.check_table(p)?;let(select,count)=selection(p)?;
            if text(p,"action","")=="preview"{let sql=s.preview_select(&select)?;let(columns,rows)=s.display_rows(&sql,Some(1024))?;json!({"columns":columns,"rows":rows,"cell_character_limit":1024})}
            else{let n:u64=s.rows(&count)?.1[0][0].as_ref().ok_or("Missing count")?.parse()?;let(header,bytes,count)=s.sample(&select)?;json!({"rows":n,"estimated_bytes":header+3+bytes.saturating_mul(n).checked_div(count).unwrap_or(0),"sample_rows":count})}
        },_=>return Err(failure("ODC-CONFIG-001","Unknown database operation"))
    };
    s.execute("ROLLBACK")?;
    Ok(result)
}

pub fn export(
    p: &Value,
    output: &Path,
    overwrite: bool,
    cancel: Arc<AtomicBool>,
    received: Arc<AtomicU64>,
) -> Result<Value> {
    let started = Instant::now();
    let mut destination = DatabaseCsv::new(p, output, overwrite)?;
    let result = (|| -> Result<Value> {
        let mut s = Session::open(p, cancel.clone())?;
        s.check_table(p)?;
        let (select, count) = selection(p)?;
        let n: u64 = s.rows(&count)?.1[0][0]
            .as_ref()
            .ok_or("Missing count")?
            .parse()?;
        let snapshot = s.rows("SELECT UTC_TIMESTAMP(6)")?.1[0][0].clone();
        let stream = s.rt.block_on(database_operation(
            async { s.conn.query_iter(&select).await.map_err(db_error) },
            &s.cancel,
            s.limit,
        ))?;
        let columns = stream
            .columns_ref()
            .iter()
            .map(|c| c.name_str().into_owned())
            .collect::<Vec<_>>();
        if columns.len() > 256 {
            return Err(failure("ODC-DB-001", "Too many columns"));
        }
        let header = record(&columns.iter().cloned().map(Some).collect::<Vec<_>>());
        let mut reader = CopyReader {
            rt: &s.rt,
            stream,
            cancel: &s.cancel,
            limit: s.limit,
            chunk: header,
            offset: 0,
            received: ReceivedCsv::new(&received),
        };
        let pending = destination.stage(&mut reader, n, &columns, &cancel)?;
        let received = reader.received.summary();
        drop(reader);
        s.execute("ROLLBACK")?;
        pending.finish(received, snapshot, started, "ssh-tls-mysql", &cancel)
    })();
    result.map_err(|error| destination.incomplete_error(error))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sql_and_csv_preserve_boundaries() {
        assert_eq!(identifier("a`b").unwrap(), "`a``b`");
        assert!(identifier("a\0b").is_err());
        assert!(!literal("' OR 1=1;\\").contains("OR"));
        assert!(selection(&json!({"database_name":"a","schema":"b","table":"t"})).is_err());
        let bytes = record(&[None, Some("".into()), Some("日本語,\"\n".into())]);
        assert_eq!(
            String::from_utf8(bytes.clone()).unwrap(),
            ",\"\",\"日本語,\"\"\n\"\n"
        );
        let row = csv::ReaderBuilder::new()
            .has_headers(false)
            .from_reader(bytes.as_slice())
            .records()
            .next()
            .unwrap()
            .unwrap();
        assert_eq!(&row[2], "日本語,\"\n");
    }
    #[test]
    fn converted_utc_boundaries_reach_mysql_predicate_unchanged() {
        let (select, count) = selection(&json!({"database_name":"sensor","schema":"sensor","table":"readings","time_column":"measured_at","start":"2026-01-01 00:00:00","end":"2026-01-02 00:00:00"})).unwrap();
        for sql in [select, count] {
            assert!(sql.contains(&format!(
                "`measured_at` >= {}",
                literal("2026-01-01 00:00:00")
            )));
            assert!(sql.contains(&format!(
                "`measured_at` < {}",
                literal("2026-01-02 00:00:00")
            )));
        }
    }
    #[test]
    fn profile_retains_kind_and_ca_without_password() {
        let p=crate::settings::sanitized_profile(&json!({"db_type":"mysql","_database":{"tls_ca":"ca.pem","user":"u","password":"sentinel"}})).unwrap();
        assert_eq!(p["db_type"], "mysql");
        assert_eq!(p["_database"]["tls_ca"], "ca.pem");
        assert!(!p.to_string().contains("sentinel"));
    }
    #[test]
    #[ignore = "requires an explicit read-only MySQL 8.4 test profile"]
    fn real_mysql_contract() {
        let path = std::env::var("ODC_MYSQL_TEST_PROFILE").expect("profile required");
        let p: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let mut s = Session::open(&p, Arc::new(AtomicBool::new(false))).unwrap();
        assert!(
            s.execute("CREATE TABLE odc_must_not_create (id INT)")
                .is_err()
        );
        let (_,rows)=s.rows("SELECT NULL, '', CONVERT(0xe697a5e69cace8aa9e USING utf8mb4), CONVERT(CONCAT('a',CHAR(10),'b') USING utf8mb4), CAST(123.4500 AS DECIMAL(10,4)), X'00ff', CAST('2026-01-02 03:04:05.123456' AS DATETIME(6))").unwrap();
        assert_eq!(
            rows[0],
            vec![
                None,
                Some("".into()),
                Some("日本語".into()),
                Some("a\nb".into()),
                Some("123.4500".into()),
                Some("0x00ff".into()),
                Some("2026-01-02 03:04:05.123456".into())
            ]
        );
        let fixture = "SELECT REPEAT(CONVERT(0xf09f9880 USING utf8mb4),1250000) AS huge_text, CAST(REPEAT('x',5000000) AS BINARY) AS huge_blob, NULL AS nil, '' AS empty_value, REPEAT('x',1024) AS exact_value, REPEAT('x',1025) AS over_value, X'00ff' AS short_binary";
        let sql = s.preview_select(fixture).unwrap();
        // Check data delivered by MySQL BEFORE the application's display truncation.
        let raw = s.rows(&sql).unwrap();
        assert_eq!(raw.1[0][0].as_ref().unwrap().len(), 4100);
        assert_eq!(raw.1[0][1].as_ref().unwrap().len(), 1026);
        assert_eq!(raw.1[0][2], None);
        assert_eq!(raw.1[0][3].as_deref(), Some(""));
        assert_eq!(raw.1[0][4].as_ref().unwrap().len(), 1024);
        assert_eq!(raw.1[0][5].as_ref().unwrap().len(), 1025);
        assert_eq!(raw.1[0][6].as_deref(), Some("0x00ff"));
        let preview = s.display_rows(&sql, Some(1024)).unwrap();
        assert_eq!(preview.1[0][0].as_ref().unwrap().chars().count(), 1025);
        assert!(preview.1[0][0].as_ref().unwrap().ends_with('…'));
        assert!(!preview.1[0][4].as_ref().unwrap().ends_with('…'));
        let (header, bytes, count) = s
            .sample(&format!(
                "SELECT REPEAT('x',5000) FROM {}.{}",
                identifier(database(&p)).unwrap(),
                identifier(text(&p, "table", "")).unwrap()
            ))
            .unwrap();
        assert!(header > 0);
        assert_eq!(count, 1000);
        assert_eq!(bytes, 5_001_000);
        drop(s);
        for action in ["databases", "list", "preview", "estimate"] {
            let mut q = p.clone();
            q["action"] = json!(action);
            let result = crate::query(&q).unwrap();
            if action == "estimate" {
                assert_eq!(result["rows"], 647604);
            }
            println!("mysql {action}: ok");
        }
        assert!(
            Session::open_verified(
                &p,
                Arc::new(AtomicBool::new(false)),
                Some("invalid.example")
            )
            .is_err()
        );
        let mut bad = p.clone();
        bad["_database"]["password"] = json!("invalid-test-password");
        assert!(
            query(&bad)
                .unwrap_err()
                .to_string()
                .starts_with("ODC-DB-002:")
        );
        bad = p.clone();
        bad["_database"].as_object_mut().unwrap().remove("tls_ca");
        assert!(query(&bad).is_err());
        let mut s = Session::open(&p, Arc::new(AtomicBool::new(false))).unwrap();
        s.limit = Duration::from_millis(10);
        assert!(
            s.rows("SELECT SLEEP(2)")
                .unwrap_err()
                .to_string()
                .starts_with("ODC-TIMEOUT-001:")
        );
        drop(s);
        let folder = tempfile::tempdir().unwrap();
        let output = folder.path().join("cancel.csv");
        let cancel = Arc::new(AtomicBool::new(false));
        let received = Arc::new(AtomicU64::new(0));
        let c = cancel.clone();
        let r = received.clone();
        let watcher = std::thread::spawn(move || {
            for _ in 0..1000 {
                if r.load(Ordering::Relaxed) > 10000 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            c.store(true, Ordering::Relaxed);
        });
        let result = export(&p, &output, false, cancel, received);
        watcher.join().unwrap();
        assert!(result.is_err());
        assert!(!output.exists());
        let mut subset = p.clone();
        subset["columns"] = json!(["id"]);
        subset["time_column"] = json!("measured_at");
        subset["start"] = json!("9999-01-01 00:00:00");
        subset.as_object_mut().unwrap().remove("end");
        let result = export(
            &subset,
            &output,
            false,
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicU64::new(0)),
        )
        .unwrap();
        assert_eq!(result["rows"], 0);
        assert!(
            export(
                &subset,
                &output,
                false,
                Arc::new(AtomicBool::new(false)),
                Arc::new(AtomicU64::new(0))
            )
            .is_err()
        );
    }
}

-- IP disimpan sebagai BLOB 16 byte (IPv4 = ::ffff:a.b.c.d), ts = detik Unix.
CREATE TABLE IF NOT EXISTS flows (
    ts INTEGER NOT NULL, exporter BLOB NOT NULL, src_ip BLOB NOT NULL, dst_ip BLOB NOT NULL,
    src_port INTEGER NOT NULL, dst_port INTEGER NOT NULL, protocol INTEGER NOT NULL,
    tcp_flags INTEGER NOT NULL, tos INTEGER NOT NULL,
    input_if INTEGER NOT NULL, output_if INTEGER NOT NULL,
    bytes INTEGER NOT NULL, packets INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
    direction TEXT NOT NULL, app_port INTEGER NOT NULL,
    src_asn INTEGER NOT NULL, dst_asn INTEGER NOT NULL,
    platform TEXT NOT NULL, as_org TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flows_ts ON flows (ts);

CREATE TABLE IF NOT EXISTS traffic_1m (
    ts INTEGER NOT NULL, exporter BLOB NOT NULL, direction TEXT NOT NULL, protocol INTEGER NOT NULL,
    input_if INTEGER NOT NULL, output_if INTEGER NOT NULL, platform TEXT NOT NULL, as_org TEXT NOT NULL,
    bytes INTEGER NOT NULL, packets INTEGER NOT NULL, flows INTEGER NOT NULL,
    PRIMARY KEY (ts, exporter, direction, protocol, input_if, output_if, platform, as_org)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS conversations_5m (
    ts INTEGER NOT NULL, exporter BLOB NOT NULL, src_ip BLOB NOT NULL, dst_ip BLOB NOT NULL,
    protocol INTEGER NOT NULL, app_port INTEGER NOT NULL, direction TEXT NOT NULL,
    input_if INTEGER NOT NULL, output_if INTEGER NOT NULL, platform TEXT NOT NULL, as_org TEXT NOT NULL,
    bytes INTEGER NOT NULL, packets INTEGER NOT NULL, flows INTEGER NOT NULL,
    PRIMARY KEY (ts, exporter, src_ip, dst_ip, protocol, app_port, direction, input_if, output_if, platform, as_org)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS exporters (
    exporter BLOB PRIMARY KEY, version TEXT NOT NULL,
    first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    packets INTEGER NOT NULL, flows INTEGER NOT NULL, bytes INTEGER NOT NULL,
    missing_template INTEGER NOT NULL, parse_errors INTEGER NOT NULL
);

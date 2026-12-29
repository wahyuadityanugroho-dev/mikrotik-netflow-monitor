-- Alamat IP disimpan sebagai IPv6; IPv4 memakai bentuk ::ffff:a.b.c.d agar
-- filter CIDR cukup berupa perbandingan rentang untuk kedua keluarga alamat.
CREATE TABLE IF NOT EXISTS flows
(
    ts           DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    exporter     IPv6 CODEC(ZSTD(1)),
    src_ip       IPv6 CODEC(ZSTD(1)),
    dst_ip       IPv6 CODEC(ZSTD(1)),
    src_port     UInt16 CODEC(ZSTD(1)),
    dst_port     UInt16 CODEC(ZSTD(1)),
    protocol     UInt8,
    tcp_flags    UInt8,
    tos          UInt8,
    input_if     UInt32 CODEC(ZSTD(1)),
    output_if    UInt32 CODEC(ZSTD(1)),
    bytes        UInt64 CODEC(T64, ZSTD(1)),
    packets      UInt64 CODEC(T64, ZSTD(1)),
    duration_ms  UInt32 CODEC(ZSTD(1)),
    direction    LowCardinality(String),
    app_port     UInt16 CODEC(ZSTD(1)),
    src_asn      UInt32 CODEC(ZSTD(1)),
    dst_asn      UInt32 CODEC(ZSTD(1)),
    platform     LowCardinality(String),
    as_org       LowCardinality(String),
    INDEX idx_src src_ip TYPE bloom_filter(0.01) GRANULARITY 4,
    INDEX idx_dst dst_ip TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, exporter, src_ip)
TTL ts + INTERVAL ${RAW_RETENTION_DAYS} DAY
SETTINGS ttl_only_drop_parts = 1;

-- Kardinalitas rendah: grafik, KPI, dan persentase platform.
CREATE TABLE IF NOT EXISTS traffic_1m
(
    ts         DateTime('UTC'),
    exporter   IPv6,
    direction  LowCardinality(String),
    protocol   UInt8,
    input_if   UInt32,
    output_if  UInt32,
    platform   LowCardinality(String),
    as_org     LowCardinality(String),
    bytes      UInt64,
    packets    UInt64,
    flows      UInt64
)
ENGINE = SummingMergeTree((bytes, packets, flows))
PARTITION BY toYYYYMM(ts)
ORDER BY (ts, exporter, direction, protocol, input_if, output_if, platform, as_org)
TTL ts + INTERVAL ${ROLLUP_RETENTION_DAYS} DAY;

CREATE MATERIALIZED VIEW IF NOT EXISTS traffic_1m_mv TO traffic_1m AS
SELECT
    toStartOfMinute(f.ts) AS ts, f.exporter AS exporter, f.direction AS direction,
    f.protocol AS protocol, f.input_if AS input_if, f.output_if AS output_if,
    f.platform AS platform, f.as_org AS as_org,
    sum(f.bytes) AS bytes, sum(f.packets) AS packets, count() AS flows
FROM flows AS f
GROUP BY ts, exporter, direction, protocol, input_if, output_if, platform, as_org;

-- Per percakapan: top talkers dan filter IP pada rentang panjang.
CREATE TABLE IF NOT EXISTS conversations_5m
(
    ts         DateTime('UTC'),
    exporter   IPv6,
    src_ip     IPv6 CODEC(ZSTD(1)),
    dst_ip     IPv6 CODEC(ZSTD(1)),
    protocol   UInt8,
    app_port   UInt16,
    direction  LowCardinality(String),
    input_if   UInt32,
    output_if  UInt32,
    platform   LowCardinality(String),
    as_org     LowCardinality(String),
    bytes      UInt64,
    packets    UInt64,
    flows      UInt64
)
ENGINE = SummingMergeTree((bytes, packets, flows))
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, exporter, src_ip, dst_ip, protocol, app_port, direction, input_if, output_if, platform, as_org)
TTL ts + INTERVAL ${ROLLUP_RETENTION_DAYS} DAY
SETTINGS ttl_only_drop_parts = 1;

CREATE MATERIALIZED VIEW IF NOT EXISTS conversations_5m_mv TO conversations_5m AS
SELECT
    toStartOfFiveMinutes(f.ts) AS ts, f.exporter AS exporter, f.src_ip AS src_ip, f.dst_ip AS dst_ip,
    f.protocol AS protocol, f.app_port AS app_port, f.direction AS direction,
    f.input_if AS input_if, f.output_if AS output_if, f.platform AS platform, f.as_org AS as_org,
    sum(f.bytes) AS bytes, sum(f.packets) AS packets, count() AS flows
FROM flows AS f
GROUP BY ts, exporter, src_ip, dst_ip, protocol, app_port, direction, input_if, output_if, platform, as_org;

CREATE TABLE IF NOT EXISTS exporters
(
    exporter         IPv6,
    version          LowCardinality(String),
    first_seen       DateTime('UTC'),
    last_seen        DateTime('UTC'),
    packets          UInt64,
    flows            UInt64,
    bytes            UInt64,
    missing_template UInt64,
    parse_errors     UInt64,
    updated_at       DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY exporter;

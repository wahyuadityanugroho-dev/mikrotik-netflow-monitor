export const PROTOCOLS: Record<number, string> = {
  1: 'ICMP', 2: 'IGMP', 4: 'IPIP', 6: 'TCP', 17: 'UDP', 41: 'IPv6', 47: 'GRE', 50: 'ESP',
  51: 'AH', 58: 'ICMPv6', 89: 'OSPF', 103: 'PIM', 112: 'VRRP', 115: 'L2TP', 132: 'SCTP',
};

export const protocolName = (n: number): string => PROTOCOLS[n] ?? `Proto ${n}`;

/** Menerima "tcp", "TCP", atau "6". */
export function parseProtocol(input: string): number | null {
  const s = input.trim();
  if (/^\d{1,3}$/.test(s)) return Number(s) <= 255 ? Number(s) : null;
  const hit = Object.entries(PROTOCOLS).find(([, name]) => name.toLowerCase() === s.toLowerCase());
  return hit ? Number(hit[0]) : null;
}

const PORTS: Record<number, string> = {
  20: 'FTP data', 21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 67: 'DHCP', 68: 'DHCP',
  69: 'TFTP', 80: 'HTTP', 88: 'Kerberos', 110: 'POP3', 123: 'NTP', 135: 'MS RPC', 137: 'NetBIOS',
  138: 'NetBIOS', 139: 'NetBIOS', 143: 'IMAP', 161: 'SNMP', 162: 'SNMP trap', 179: 'BGP', 389: 'LDAP',
  443: 'HTTPS / QUIC', 445: 'SMB', 465: 'SMTPS', 500: 'IKE', 514: 'Syslog', 587: 'SMTP submission',
  636: 'LDAPS', 853: 'DNS over TLS', 873: 'rsync', 993: 'IMAPS', 995: 'POP3S', 1194: 'OpenVPN',
  1433: 'MS SQL', 1521: 'Oracle', 1701: 'L2TP', 1723: 'PPTP', 1812: 'RADIUS', 1813: 'RADIUS acct',
  1935: 'RTMP', 2049: 'NFS', 2055: 'NetFlow', 3128: 'Proxy', 3306: 'MySQL', 3389: 'RDP',
  3478: 'STUN / TURN', 4500: 'IPsec NAT-T', 5060: 'SIP', 5061: 'SIP TLS', 5222: 'XMPP / WhatsApp',
  5223: 'Apple Push', 5228: 'Google Play', 5432: 'PostgreSQL', 5900: 'VNC', 6379: 'Redis',
  6881: 'BitTorrent', 8080: 'HTTP alt', 8291: 'WinBox', 8443: 'HTTPS alt', 8728: 'RouterOS API',
  8729: 'RouterOS API TLS', 13231: 'WireGuard', 27015: 'Steam', 51820: 'WireGuard',
};

export const portName = (p: number): string => PORTS[p] ?? '';

/**
 * Port sisi layanan. Port yang dikenal menang; selain itu port terkecil, karena
 * sisi klien hampir selalu memakai port ephemeral yang tinggi.
 */
export function servicePort(src: number, dst: number): number {
  const s = src in PORTS, d = dst in PORTS;
  if (s !== d) return s ? src : dst;
  if (src === 0 || dst === 0) return src || dst;
  return Math.min(src, dst);
}

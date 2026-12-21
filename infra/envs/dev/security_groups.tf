# The hub's tasks have public IPs (no NAT gateway), so this group is their only inbound guard, and it
# admits nothing: Slack reaches the hub through the tunnel sidecar on localhost.
resource "aws_security_group" "hub" {
  name        = "${local.name}-hub"
  description = "The hub: nothing in; HTTPS, the tunnel and Postgres out"
  vpc_id      = aws_vpc.main.id
}

# HTTPS out over the public IP: AWS APIs (ECR, logs, Secrets Manager, web search), the AI gateway,
# Slack, and the pages read_page reads.
# ponytail: internet egress is the price of no NAT and no endpoints; endpoints if prod needs it sealed.
resource "aws_vpc_security_group_egress_rule" "hub_https" {
  security_group_id = aws_security_group.hub.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# HTTP out, for read_page on pages served without TLS. Which addresses it may reach is the hub's own
# check (agent/lib/read-page.ts): only public ones, never the VPC or the task's metadata.
resource "aws_vpc_security_group_egress_rule" "hub_http" {
  security_group_id = aws_security_group.hub.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

# cloudflared dials Cloudflare's edge on 7844 (QUIC over UDP, falling back to HTTP/2 over TCP).
resource "aws_vpc_security_group_egress_rule" "hub_to_tunnel" {
  for_each          = toset(["tcp", "udp"])
  security_group_id = aws_security_group.hub.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = each.key
  from_port         = 7844
  to_port           = 7844
}

resource "aws_vpc_security_group_egress_rule" "hub_to_db" {
  security_group_id            = aws_security_group.hub.id
  referenced_security_group_id = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "db_from_hub" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.hub.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

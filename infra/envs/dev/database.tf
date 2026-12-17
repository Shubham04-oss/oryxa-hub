resource "aws_db_subnet_group" "main" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}

# Ingress rules name the task security group that may connect (security_groups.tf); no CIDRs.
resource "aws_security_group" "db" {
  name        = "${local.name}-db"
  description = "RDS: Postgres from the hub's tasks only"
  vpc_id      = aws_vpc.main.id
}

resource "aws_db_parameter_group" "main" {
  name   = local.name
  family = "postgres${split(".", var.db_engine_version)[0]}"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
    # RDS reports this static parameter as pending-reboot; matching it stops a diff on every plan.
    apply_method = "pending-reboot"
  }
}

# A full destroy and re-apply gets a new suffix, so the next final snapshot never clashes with this one.
resource "random_id" "db_final_snapshot" {
  byte_length = 4
}

# One instance, two databases: `hub` (ours, created here) and `eve_world` (eve's, created by the
# migrate task with its own role). The master user owns the schema and is used only by that task.
resource "aws_db_instance" "main" {
  identifier     = local.name
  engine         = "postgres"
  engine_version = var.db_engine_version
  # Minor upgrades go through var.db_engine_version, so state never drifts from what runs.
  auto_minor_version_upgrade    = false
  instance_class                = var.db_instance_class
  storage_type                  = "gp3"
  allocated_storage             = 20
  max_allocated_storage         = 100
  db_name                       = "hub"
  username                      = "hub_migrate"
  manage_master_user_password   = true
  master_user_secret_kms_key_id = aws_kms_key.main.arn
  db_subnet_group_name          = aws_db_subnet_group.main.name
  vpc_security_group_ids        = [aws_security_group.db.id]
  parameter_group_name          = aws_db_parameter_group.main.name
  publicly_accessible           = false
  multi_az                      = false
  storage_encrypted             = true
  kms_key_id                    = aws_kms_key.main.arn
  backup_retention_period       = 7
  deletion_protection           = var.db_deletion_protection
  skip_final_snapshot           = var.db_skip_final_snapshot
  final_snapshot_identifier     = "${local.name}-final-${random_id.db_final_snapshot.hex}"
  # Pinned so a change of RDS default CA cannot break certificate checks (certs/ holds this root).
  ca_cert_identifier = "rds-ca-rsa2048-g1"
}

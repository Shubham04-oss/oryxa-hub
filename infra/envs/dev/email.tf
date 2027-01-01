# The hub's own email, through SES: the sign-in code, and what an event asks for (docs/auth.md, section 3.2). Off until
# `own_email` is true. The domain is verified in SES by hand (docs/deploy.md, Email), so its identity
# is named here and never owned.
locals {
  # On the domain itself, not on hub.<domain>: its DMARC policy is strict about that.
  email_address = "signin@${var.domain}"
  # Where an answer to one goes: a mailbox that a person reads (docs/deploy.md, Email).
  reply_address = "hello@${var.domain}"
}

# Never with an event destination for opens or clicks: SES would then put a picture and links of its own in each
# email, to tell who opened it.
resource "aws_sesv2_configuration_set" "main" {
  count                  = var.own_email ? 1 : 0
  configuration_set_name = local.name
  # A code lets its holder in: a server that takes no TLS gets no code, rather than one in the clear.
  delivery_options {
    tls_policy = "REQUIRE"
  }
  # SES keeps the addresses that bounced or complained, so the hub keeps none.
  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }
}

resource "aws_iam_role_policy" "hub_email" {
  count = var.own_email ? 1 : 0
  name  = "send-sign-in-codes"
  role  = aws_iam_role.hub_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = "ses:SendEmail"
      Resource = [
        "arn:aws:ses:${var.region}:${local.account_id}:identity/${var.domain}",
        aws_sesv2_configuration_set.main[0].arn,
      ]
      Condition = { StringEquals = { "ses:FromAddress" = local.email_address } }
    }]
  })
}

# The events that become emails (events.tf): the hub takes them itself, as it has WorkOS's key, which knows the address.
resource "aws_iam_role_policy" "hub_mail_queues" {
  count = var.own_email ? 1 : 0
  name  = "take-what-becomes-an-email"
  role  = aws_iam_role.hub_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      # The last one to hold an event until it is due.
      Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"]
      Resource = [for name in keys(local.emails) : aws_sqs_queue.events[name].arn]
    }]
  })
}

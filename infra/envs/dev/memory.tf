# Scoped per-person AgentCore Memory (ORY-363, ORY-399). Off until `agentcore_memory` is true.
# Explicit saves/edits/deletes use direct memory records under `/users/<orgId>/<personId>`, while
# turn-capture events feed built-in semantic and user-preference strategies per `<orgId>_<personId>`.
resource "aws_bedrockagentcore_memory" "main" {
  count                 = var.agentcore_memory ? 1 : 0
  region                = var.memory_region
  name                  = replace(local.name, "-", "_")
  description           = "Scoped per-person long-term memory for Oryxa Hub"
  event_expiry_duration = 90
}

resource "aws_bedrockagentcore_memory_strategy" "semantic" {
  count               = var.agentcore_memory ? 1 : 0
  region              = var.memory_region
  memory_id           = aws_bedrockagentcore_memory.main[0].id
  name                = "semantic"
  type                = "SEMANTIC"
  description         = "Extracts durable facts per person"
  namespace_templates = ["/users/{actorId}/facts"]
}

resource "aws_bedrockagentcore_memory_strategy" "user_preference" {
  count               = var.agentcore_memory ? 1 : 0
  region              = var.memory_region
  memory_id           = aws_bedrockagentcore_memory.main[0].id
  name                = "user_preference"
  type                = "USER_PREFERENCE"
  description         = "Extracts user preferences per person"
  namespace_templates = ["/users/{actorId}/preferences"]
  depends_on          = [aws_bedrockagentcore_memory_strategy.semantic]
}

resource "aws_iam_role_policy" "hub_memory" {
  count = var.agentcore_memory ? 1 : 0
  name  = "agentcore-memory"
  role  = aws_iam_role.hub_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "bedrock-agentcore:CreateEvent",
        "bedrock-agentcore:ListEvents",
        "bedrock-agentcore:DeleteEvent",
        "bedrock-agentcore:RetrieveMemoryRecords",
        "bedrock-agentcore:ListMemoryRecords",
        "bedrock-agentcore:GetMemoryRecord",
        "bedrock-agentcore:DeleteMemoryRecord",
        "bedrock-agentcore:BatchCreateMemoryRecords",
        "bedrock-agentcore:BatchUpdateMemoryRecords",
        "bedrock-agentcore:BatchDeleteMemoryRecords",
      ]
      Resource = aws_bedrockagentcore_memory.main[0].arn
    }]
  })
}

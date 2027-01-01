package com.rodgervvv.openmail.domain

object BoardEngine {
    val builtInIds = listOf("important", "pending", "verification")

    fun defaults(): List<BoardDefinition> = listOf(
        BoardDefinition(
            id = "important",
            title = "Important",
            icon = "Flame",
            description = "High-priority mail that needs attention.",
            position = 0,
            builtIn = true,
        ),
        BoardDefinition(
            id = "pending",
            title = "Needs reply",
            icon = "ListChecks",
            description = "Mail waiting for your reply.",
            position = 1,
            builtIn = true,
        ),
        BoardDefinition(
            id = "verification",
            title = "Verification codes",
            icon = "KeyRound",
            description = "One-time codes, kept out of Important.",
            position = 2,
            builtIn = true,
        ),
    )

    fun evaluate(
        definition: BoardDefinition,
        messages: List<MailMessage>,
        actions: Map<String, String> = emptyMap(),
        nowMs: Long = System.currentTimeMillis(),
    ): BoardView {
        if (!definition.enabled) return BoardView(definition, emptyList(), 0, 0)
        val candidates = messages.filter { message ->
            if (message.folder != MessageFolder.INBOX || message.archivedAt != null || message.completedAt != null) return@filter false
            if (actions[message.id] == "complete" || actions[message.id] == "suppress") return@filter false
            if (definition.builtIn) {
                when (definition.id) {
                    "important" -> message.aiPriority == AiPriority.HIGH && !message.isVerification
                    "pending" -> message.aiNeedsReply && !message.isVerification
                    "verification" -> message.verificationCode != null &&
                        (message.verificationExpiresAt == null || message.verificationExpiresAt > nowMs)
                    else -> false
                }
            } else {
                matches(definition.rule, message)
            }
        }
        val sorted = candidates.sortedWith(
            if (definition.rule?.sort == "deadline") {
                compareBy<MailMessage> { it.verificationExpiresAt ?: it.dateMs }
            } else {
                compareByDescending<MailMessage> { it.dateMs }.thenByDescending { it.uid }
            },
        )
        val items = sorted.map { BoardItem(definition.id, it) }
        return BoardView(
            definition = definition,
            items = items,
            total = items.size,
            newCount = items.count { it.message.dateMs > nowMs - DAY_MS && !it.message.seen },
        )
    }

    fun matches(rule: BoardRule?, message: MailMessage): Boolean {
        if (rule == null) return false
        if (rule.include.any { !clauseMatches(it, message) }) return false
        return rule.exclude.none { clauseMatches(it, message) }
    }

    private fun clauseMatches(clause: BoardClause, message: MailMessage): Boolean {
        val haystack = when (clause.field) {
            "subject" -> message.subject.orEmpty()
            "sender" -> "${message.from?.name.orEmpty()} ${message.from?.address.orEmpty()}"
            "account" -> message.accountId
            "category" -> message.categoryId.orEmpty()
            "deadline" -> (message.verificationExpiresAt ?: message.dateMs).toString()
            "validity" -> "${message.verificationExpiresAt ?: 0} ${message.verificationCode.orEmpty()}"
            else -> "${message.subject.orEmpty()} ${message.snippet.orEmpty()} ${message.bodyText.orEmpty()} ${message.aiSummary.orEmpty()}"
        }.lowercase()
        if (clause.terms.isEmpty()) return true
        return clause.terms.any { it.isNotEmpty() && haystack.contains(it.lowercase()) }
    }

    fun localRule(description: String): BoardRule {
        val normalized = description.trim()
        if (normalized.isEmpty()) return BoardRule(include = emptyList())
        val lower = normalized.lowercase()
        val keywords = listOf(
            "发票", "invoice", "receipt", "航班", "flight", "账单", "bill",
            "订单", "order", "验证码", "verification", "deadline", "截止",
        )
        val clauses = keywords.filter(lower::contains).takeIf { it.isNotEmpty() }?.let {
            listOf(BoardClause("text", it))
        } ?: run {
            listOf(BoardClause("text", normalized.split(Regex("\\s+")).filter { it.length > 1 }))
        }
        return BoardRule(
            include = clauses,
            sort = if (lower.contains("deadline") || lower.contains("截止")) "deadline" else "newest",
        )
    }

    fun mergeDefinitions(
        incoming: List<BoardDefinition>,
        defaults: List<BoardDefinition> = defaults(),
    ): List<BoardDefinition> {
        val result = defaults.associateBy { it.id }.toMutableMap()
        incoming.filter { it.id != "award" }.forEach { result[it.id] = it }
        defaults.forEach { definition ->
            result[definition.id]?.let { saved ->
                result[definition.id] = saved.copy(
                    title = definition.title,
                    icon = definition.icon,
                    builtIn = true,
                )
            }
        }
        return result.values.sortedWith(compareBy<BoardDefinition> { it.position }.thenBy { it.id })
    }

    private const val DAY_MS = 86_400_000L
}

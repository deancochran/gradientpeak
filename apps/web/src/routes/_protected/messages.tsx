import { zodResolver } from "@hookform/resolvers/zod";
import { invalidateConversationQueries, invalidateMessagingInboxQueries } from "@repo/api/react";
import {
  getConversationDisplayName,
  getConversationInitials,
  getConversationPreviewText,
} from "@repo/core/messaging";
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar";
import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@repo/ui/components/form";
import { Input } from "@repo/ui/components/input";
import { ScrollArea } from "@repo/ui/components/scroll-area";
import { SearchField } from "@repo/ui/components/search-field";
import { Separator } from "@repo/ui/components/separator";
import { cn } from "@repo/ui/lib/cn";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Loader2, Plus, Search, Send, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import {
  MessagesEmptyState,
  MessagesInboxErrorState,
} from "../../components/messages/messages-inbox-state";
import { useAuth } from "../../components/providers/auth-provider";
import { RouteFlashToast, type RouteFlashType } from "../../components/route-flash-toast";
import { api } from "../../lib/api/client";
import { loadRouteQuery } from "../../lib/api/route-loading";
import { parseRosterWorkspaceContext } from "../../lib/coaching/activity-plan-preparation-context";
import { contractEpochFormInputProps } from "../../lib/contract-epoch";
import { sendMessageAction } from "../../lib/messaging/server-actions";

const messageComposerSchema = z.object({
  content: z.string().trim().min(1, "Message is required"),
});

type MessageComposerValues = z.infer<typeof messageComposerSchema>;

type ComposeRecipient = {
  avatar_url?: string | null;
  id: string;
  is_public: boolean | null;
  username: string | null;
};

const coachAthleteWorkspacePath =
  /^\/organizations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/athletes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

/**
 * Messaging only accepts a known internal coach-workspace path as its return
 * context.  Do not turn this into a general redirect parameter.
 */
function parseCoachWorkspaceReturn(value: unknown) {
  if (typeof value !== "string" || value.includes("\\") || value.includes("#")) return undefined;
  const rawPathname = value.split(/[?#]/, 1)[0];
  if (!rawPathname || !coachAthleteWorkspacePath.test(rawPathname)) return undefined;
  let url: URL;
  try {
    url = new URL(value, "https://gradientpeak.invalid");
  } catch {
    return undefined;
  }
  if (
    url.origin !== "https://gradientpeak.invalid" ||
    !value.startsWith("/") ||
    !coachAthleteWorkspacePath.test(url.pathname)
  )
    return undefined;
  const entries = [...url.searchParams.entries()];
  if (
    entries.some(([key]) => key !== "rosterSearch" && key !== "rosterCursor") ||
    new Set(entries.map(([key]) => key)).size !== entries.length
  )
    return undefined;
  const context = parseRosterWorkspaceContext(Object.fromEntries(entries));
  if (
    (url.searchParams.has("rosterSearch") && !context.rosterSearch) ||
    (url.searchParams.has("rosterCursor") && !context.rosterCursor)
  )
    return undefined;
  const search = new URLSearchParams({
    ...(context.rosterSearch ? { rosterSearch: context.rosterSearch } : {}),
    ...(context.rosterCursor ? { rosterCursor: context.rosterCursor } : {}),
  });
  return `${url.pathname}${search.size > 0 ? `?${search.toString()}` : ""}`;
}

function parseComposeRecipients(value: unknown): ComposeRecipient[] {
  if (Array.isArray(value)) {
    return value
      .filter((recipient) => typeof recipient?.id === "string")
      .map((recipient) => ({
        avatar_url: typeof recipient.avatar_url === "string" ? recipient.avatar_url : null,
        id: recipient.id,
        is_public: typeof recipient.is_public === "boolean" ? recipient.is_public : null,
        username: typeof recipient.username === "string" ? recipient.username : null,
      }));
  }

  if (typeof value !== "string" || value.length === 0) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as Array<
      Pick<ComposeRecipient, "id" | "is_public" | "username">
    >;
    return parsed
      .filter((recipient) => typeof recipient?.id === "string")
      .map((recipient) => ({
        id: recipient.id,
        is_public: typeof recipient.is_public === "boolean" ? recipient.is_public : null,
        username: typeof recipient.username === "string" ? recipient.username : null,
        avatar_url: null,
      }));
  } catch {
    return [];
  }
}

function serializeComposeRecipients(recipients: ComposeRecipient[]) {
  if (recipients.length === 0) {
    return undefined;
  }

  return JSON.stringify(
    recipients.map((recipient) => ({
      id: recipient.id,
      is_public: recipient.is_public,
      username: recipient.username,
    })),
  );
}

export const Route = createFileRoute("/_protected/messages")({
  validateSearch: (search: Record<string, unknown>) => ({
    compose: search.compose === true || search.compose === "true",
    composeGroup: typeof search.composeGroup === "string" ? search.composeGroup : undefined,
    composeQuery: typeof search.composeQuery === "string" ? search.composeQuery : undefined,
    composeRecipients: parseComposeRecipients(search.composeRecipients),
    conversationId: typeof search.conversationId === "string" ? search.conversationId : undefined,
    returnTo: parseCoachWorkspaceReturn(search.returnTo),
    flash: typeof search.flash === "string" ? search.flash : undefined,
    flashType:
      search.flashType === "success" || search.flashType === "error" || search.flashType === "info"
        ? (search.flashType as RouteFlashType)
        : undefined,
  }),
  loaderDeps: ({ search }) => ({ compose: search.compose, conversationId: search.conversationId }),
  loader: async ({ context, deps }) => {
    let conversations:
      | Awaited<ReturnType<typeof context.apiUtils.messaging.getConversations.fetch>>
      | undefined;
    await loadRouteQuery(
      () => context.apiUtils.messaging.getConversations.getData(undefined),
      async () => {
        conversations = await context.apiUtils.messaging.getConversations.fetch(undefined);
        return conversations;
      },
    );
    conversations ??= context.apiUtils.messaging.getConversations.getData(undefined);
    if (
      !deps.compose &&
      deps.conversationId &&
      conversations?.some(({ id }) => id === deps.conversationId)
    ) {
      const input = { conversation_id: deps.conversationId };
      await loadRouteQuery(
        () => context.apiUtils.messaging.getMessages.getData(input),
        () => context.apiUtils.messaging.getMessages.fetch(input),
      );
    }
  },
  component: MessagesPage,
});

function MessagesPage() {
  const { user } = useAuth();
  const utils = api.useUtils();

  const navigate = Route.useNavigate();
  const {
    compose,
    composeGroup,
    composeQuery,
    composeRecipients,
    conversationId,
    returnTo,
    flash,
    flashType,
  } = Route.useSearch();
  const conversationsQuery = api.messaging.getConversations.useQuery(undefined, {
    refetchInterval: 5000,
  });
  const conversations = conversationsQuery.data ?? [];
  const selectedConversation = compose
    ? null
    : (conversations.find((conversation) => conversation.id === conversationId) ?? null);
  const selectedId = selectedConversation?.id ?? null;
  const { data: messages = [] } = api.messaging.getMessages.useQuery(
    { conversation_id: selectedId ?? "" },
    { enabled: Boolean(selectedId), refetchInterval: 5000 },
  );
  const trimmedComposeQuery = composeQuery?.trim() ?? "";
  const {
    data: searchedUsers,
    isError: searchUsersError,
    isFetching: searchUsersFetching,
    refetch: refetchSearchUsers,
  } = api.social.searchUsers.useQuery(
    {
      query: trimmedComposeQuery || undefined,
      limit: 20,
    },
    { enabled: compose, retry: false },
  );
  const markAsReadMutation = api.messaging.markAsRead.useMutation({
    onSettled: async () => invalidateMessagingInboxQueries(utils),
  });
  const getOrCreateDMMutation = api.messaging.getOrCreateDM.useMutation();
  const createConversationMutation = api.messaging.createConversation.useMutation();
  const [selectedRecipients, setSelectedRecipients] =
    useState<ComposeRecipient[]>(composeRecipients);
  const [groupName, setGroupName] = useState(composeGroup ?? "");
  const [composeSearchValue, setComposeSearchValue] = useState(composeQuery ?? "");
  const [composeError, setComposeError] = useState<string | null>(null);
  const [recipientAnnouncement, setRecipientAnnouncement] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const recipientResultsId = useId();
  const recipientSearchStatusId = useId();
  const lastMarkedConversationRef = useRef<string | null>(null);
  const sendInFlightRef = useRef(false);
  const sendAttemptRef = useRef(0);
  const draftRevisionRef = useRef(0);
  const messageOperationRef = useRef<{
    actorId: string;
    content: string;
    conversationId: string;
    operationId: string;
  } | null>(null);
  const messageContextRef = useRef({
    actorId: null as string | null,
    conversationId: null as string | null,
    epoch: 0,
  });
  const form = useForm<MessageComposerValues>({
    resolver: zodResolver(messageComposerSchema),
    defaultValues: {
      content: "",
    },
  });
  const sendMessageMutation = api.messaging.sendMessage.useMutation();
  const actorId = user?.id ?? null;
  if (
    messageContextRef.current.actorId !== actorId ||
    messageContextRef.current.conversationId !== selectedId
  ) {
    messageContextRef.current = {
      actorId,
      conversationId: selectedId,
      epoch: messageContextRef.current.epoch + 1,
    };
    messageOperationRef.current = null;
  }

  useEffect(() => {
    form.reset({ content: "" });
  }, [form]);

  useEffect(() => {
    if (!selectedId || !selectedConversation || messages.length === 0) {
      return;
    }

    if (selectedConversation.unread_count <= 0) {
      return;
    }

    const unreadSignature = `${selectedId}:${selectedConversation.unread_count}`;
    if (lastMarkedConversationRef.current === unreadSignature) {
      return;
    }

    markAsReadMutation.mutate(
      { conversation_id: selectedId },
      {
        onSuccess: () => {
          lastMarkedConversationRef.current = unreadSignature;
        },
      },
    );
  }, [markAsReadMutation, messages.length, selectedConversation, selectedId]);

  useEffect(() => {
    setSelectedRecipients(composeRecipients);
  }, [composeRecipients]);

  useEffect(() => {
    setGroupName(composeGroup ?? "");
  }, [composeGroup]);

  useEffect(() => {
    setComposeSearchValue(composeQuery ?? "");
  }, [composeQuery]);

  const handleSend = form.handleSubmit(async (values) => {
    if (!selectedId || !actorId || sendInFlightRef.current) {
      return;
    }

    const rawDraft = form.getValues("content");
    const attempt = sendAttemptRef.current + 1;
    const contextEpoch = messageContextRef.current.epoch;
    const draftRevision = draftRevisionRef.current;
    sendAttemptRef.current = attempt;
    sendInFlightRef.current = true;
    setSendError(null);
    const priorOperation = messageOperationRef.current;
    const operation =
      priorOperation &&
      priorOperation.actorId === actorId &&
      priorOperation.conversationId === selectedId &&
      priorOperation.content === values.content
        ? priorOperation
        : {
            actorId,
            conversationId: selectedId,
            content: values.content,
            operationId: crypto.randomUUID(),
          };
    messageOperationRef.current = operation;
    const isCurrentUi = () =>
      sendAttemptRef.current === attempt &&
      messageContextRef.current.epoch === contextEpoch &&
      draftRevisionRef.current === draftRevision &&
      form.getValues("content") === rawDraft;
    const isCurrentAttempt = () => messageOperationRef.current === operation && isCurrentUi();
    try {
      await sendMessageMutation.mutateAsync({
        content: operation.content,
        conversation_id: operation.conversationId,
        operation_id: operation.operationId,
      });
      const shouldReset = isCurrentAttempt();
      if (messageOperationRef.current === operation) messageOperationRef.current = null;
      try {
        await invalidateConversationQueries(utils, operation.conversationId);
      } catch {
        // The durable send succeeded; a cache refresh failure is not a send failure.
      }
      if (shouldReset && isCurrentUi()) form.reset({ content: "" });
    } catch (error) {
      if (isCurrentAttempt()) {
        setSendError(error instanceof Error ? error.message : "Unable to send message");
      }
    } finally {
      if (sendAttemptRef.current === attempt) sendInFlightRef.current = false;
    }
  });

  const searchCandidates = searchedUsers?.users ?? [];
  const isCreatingConversation =
    getOrCreateDMMutation.isPending || createConversationMutation.isPending;

  const updateComposeSearch = (
    updates: Partial<{ composeGroup: string | undefined; composeRecipients: ComposeRecipient[] }>,
  ) => {
    void navigate({
      to: "/messages",
      search: {
        compose: true,
        composeGroup: updates.composeGroup ?? (groupName || undefined),
        composeQuery,
        composeRecipients: updates.composeRecipients ?? selectedRecipients,
        conversationId: undefined,
        returnTo,
        flash: undefined,
        flashType: undefined,
      },
      replace: true,
    });
  };

  const toggleRecipient = (recipient: ComposeRecipient) => {
    setComposeError(null);
    const isSelected = selectedRecipients.some((entry) => entry.id === recipient.id);
    const nextRecipients = isSelected
      ? selectedRecipients.filter((entry) => entry.id !== recipient.id)
      : [...selectedRecipients, recipient];

    setSelectedRecipients(nextRecipients);
    setRecipientAnnouncement(
      isSelected
        ? `Removed @${recipient.username ?? "user"} from recipients.`
        : `Added @${recipient.username ?? "user"} to recipients.`,
    );
    updateComposeSearch({ composeRecipients: nextRecipients });
  };

  const clearRecipientAnnouncement = () => setRecipientAnnouncement("");

  const openConversation = async (id: string, successMessage: string) => {
    await Promise.all([
      invalidateMessagingInboxQueries(utils),
      invalidateConversationQueries(utils, id),
    ]);

    await navigate({
      to: "/messages",
      search: {
        compose: false,
        composeGroup: undefined,
        composeQuery: undefined,
        composeRecipients: [],
        conversationId: id,
        flash: successMessage,
        flashType: "success",
        returnTo,
      },
    });
  };

  const handleCreateConversation = async () => {
    if (selectedRecipients.length === 0) {
      setComposeError("Select at least one recipient.");
      return;
    }

    setComposeError(null);

    try {
      if (selectedRecipients.length === 1) {
        const targetRecipient = selectedRecipients[0];
        if (!targetRecipient) {
          setComposeError("Select at least one recipient.");
          return;
        }

        const conversation = await getOrCreateDMMutation.mutateAsync({
          target_user_id: targetRecipient.id,
        });

        await openConversation(conversation.id, "Conversation ready");
        return;
      }

      const conversation = await createConversationMutation.mutateAsync({
        participant_ids: selectedRecipients.map((recipient) => recipient.id),
        group_name: groupName.trim() || undefined,
      });

      await openConversation(conversation.id, "Conversation created");
    } catch (error) {
      setComposeError(error instanceof Error ? error.message : "Failed to create conversation");
      toast.error(error instanceof Error ? error.message : "Failed to create conversation");
    }
  };

  return (
    <div className="flex h-[calc(100dvh-8rem)] w-full flex-col overflow-hidden rounded-lg border bg-background">
      <RouteFlashToast
        {...(flash === undefined ? {} : { message: flash })}
        {...(flashType === undefined ? {} : { type: flashType })}
        clear={() =>
          void navigate({
            to: "/messages",
            search: {
              compose,
              composeGroup,
              composeQuery,
              composeRecipients,
              conversationId,
              flash: undefined,
              flashType: undefined,
              returnTo,
            },
            replace: true,
          })
        }
      />
      {returnTo ? (
        <div className="shrink-0 border-b px-4 py-2 text-sm">
          <a className="text-primary underline-offset-4 hover:underline" href={returnTo}>
            Return to athlete workspace
          </a>
        </div>
      ) : null}
      <div className="flex min-h-0 w-full flex-1 min-w-0">
        <div className="hidden h-full w-[28%] min-w-[18rem] max-w-[28rem] shrink-0 border-r xl:block">
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between gap-3 p-4">
              <div>
                <h1 className="font-semibold">Messages</h1>
                <div className="text-xs text-muted-foreground">
                  {conversations.length}{" "}
                  {conversations.length === 1 ? "conversation" : "conversations"}
                </div>
              </div>
              <Button asChild size="sm" variant={compose ? "default" : "outline"}>
                <Link
                  to="/messages"
                  search={{
                    compose: true,
                    composeGroup: undefined,
                    composeQuery: undefined,
                    composeRecipients: [],
                    conversationId: undefined,
                    returnTo,
                    flash: undefined,
                    flashType: undefined,
                  }}
                >
                  <Plus className="mr-2 h-4 w-4" />
                  New
                </Link>
              </Button>
            </div>
            <Separator />
            <ScrollArea className="flex-1">
              {!conversationsQuery.isError ? (
                <div className="flex flex-col gap-2 p-4">
                  {conversations.map((conversation) => {
                    const unreadCount = conversation.unread_count ?? 0;

                    return (
                      <Link
                        key={conversation.id}
                        to="/messages"
                        search={{
                          compose: false,
                          composeGroup: undefined,
                          composeQuery: undefined,
                          composeRecipients: [],
                          conversationId: conversation.id,
                          returnTo,
                          flash: undefined,
                          flashType: undefined,
                        }}
                        className={cn(
                          "flex flex-col items-start gap-2 rounded-lg border p-3 text-left text-sm transition-all hover:bg-accent",
                          selectedId === conversation.id && "bg-accent",
                        )}
                      >
                        <div className="flex w-full items-start gap-3">
                          <Avatar className="h-10 w-10">
                            <AvatarImage
                              src={conversation.peer_profile?.avatar_url || ""}
                              alt={getConversationDisplayName(conversation)}
                            />
                            <AvatarFallback>{getConversationInitials(conversation)}</AvatarFallback>
                          </Avatar>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <div
                                className={cn(
                                  "truncate font-medium",
                                  unreadCount > 0 && "font-semibold",
                                )}
                              >
                                {getConversationDisplayName(conversation)}
                              </div>
                              {unreadCount > 0 ? (
                                <Badge className="h-5 min-w-5 justify-center px-1.5">
                                  {unreadCount > 9 ? "9+" : unreadCount}
                                </Badge>
                              ) : null}
                              <div className="ml-auto shrink-0 text-xs text-muted-foreground">
                                {conversation.last_message_at
                                  ? new Date(conversation.last_message_at).toLocaleDateString()
                                  : ""}
                              </div>
                            </div>
                            <div
                              className={cn(
                                "line-clamp-2 text-xs text-muted-foreground",
                                unreadCount > 0 && "text-foreground",
                              )}
                            >
                              {getConversationPreviewText(conversation)}
                            </div>
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                  {conversations.length === 0 ? <MessagesEmptyState /> : null}
                </div>
              ) : null}
            </ScrollArea>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          {!compose ? (
            <div className="flex items-center justify-between border-b p-4 xl:hidden">
              <h1 className="font-semibold">Messages</h1>
              <Button asChild size="sm" variant="outline">
                <Link
                  to="/messages"
                  search={{
                    compose: true,
                    composeGroup: undefined,
                    composeQuery: undefined,
                    composeRecipients: [],
                    conversationId: undefined,
                    returnTo,
                    flash: undefined,
                    flashType: undefined,
                  }}
                >
                  <Plus className="mr-2 h-4 w-4" />
                  New
                </Link>
              </Button>
            </div>
          ) : null}
          {!compose && !conversationsQuery.isError && conversations.length > 0 ? (
            <div className="border-b p-3 xl:hidden">
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Conversations
              </div>
              <ScrollArea className="w-full whitespace-nowrap">
                <div className="flex gap-2">
                  {conversations.map((conversation) => {
                    const unreadCount = conversation.unread_count ?? 0;

                    return (
                      <Link
                        key={`mobile-${conversation.id}`}
                        to="/messages"
                        search={{
                          compose: false,
                          composeGroup: undefined,
                          composeQuery: undefined,
                          composeRecipients: [],
                          conversationId: conversation.id,
                          returnTo,
                          flash: undefined,
                          flashType: undefined,
                        }}
                        className={cn(
                          "flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent",
                          selectedId === conversation.id && "bg-accent",
                        )}
                      >
                        {getConversationDisplayName(conversation)}
                        {unreadCount > 0 ? (
                          <Badge className="h-5 min-w-5 justify-center px-1.5">
                            {unreadCount > 9 ? "9+" : unreadCount}
                          </Badge>
                        ) : null}
                      </Link>
                    );
                  })}
                </div>
              </ScrollArea>
            </div>
          ) : null}
          {compose ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b p-4">
                <div>
                  <h1 className="font-semibold">New message</h1>
                  <div className="text-sm text-muted-foreground">
                    Search for athletes, coaches, or friends and start a conversation.
                  </div>
                </div>
                <Button asChild variant="ghost" size="sm">
                  <Link
                    to="/messages"
                    search={{
                      compose: false,
                      composeGroup: undefined,
                      composeQuery: undefined,
                      composeRecipients: [],
                      conversationId: conversationId ?? conversations[0]?.id,
                      flash: undefined,
                      flashType: undefined,
                      returnTo,
                    }}
                  >
                    <X className="mr-2 h-4 w-4" />
                    Close
                  </Link>
                </Button>
              </div>
              <ScrollArea className="flex-1">
                <div className="space-y-6 p-4">
                  <form
                    action="/messages"
                    className="flex gap-2"
                    method="get"
                    onSubmit={clearRecipientAnnouncement}
                  >
                    <input type="hidden" name="compose" value="true" />
                    <input type="hidden" name="composeGroup" value={groupName} />
                    {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
                    <input
                      type="hidden"
                      name="composeRecipients"
                      value={serializeComposeRecipients(selectedRecipients) ?? ""}
                    />
                    <div className="flex-1">
                      <SearchField
                        aria-controls={recipientResultsId}
                        aria-describedby={recipientSearchStatusId}
                        accessibilityLabel="Search message recipients"
                        clearTestId="messages-compose-search-clear"
                        loading={searchUsersFetching}
                        loadingLabel="Searching profiles"
                        name="composeQuery"
                        onValueChange={(value) => {
                          clearRecipientAnnouncement();
                          setComposeSearchValue(value);
                        }}
                        placeholder="Search by username"
                        testId="messages-compose-search-input"
                        value={composeSearchValue}
                      />
                    </div>
                    <Button type="submit">
                      <Search className="mr-2 h-4 w-4" />
                      Search
                    </Button>
                  </form>

                  <fieldset className="space-y-3">
                    <legend className="text-sm font-medium">Recipients</legend>
                    {selectedRecipients.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {selectedRecipients.map((recipient) => (
                          <button
                            key={recipient.id}
                            type="button"
                            aria-label={`Remove @${recipient.username ?? "user"} from recipients`}
                            onClick={() => toggleRecipient(recipient)}
                            className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary"
                          >
                            @{recipient.username ?? "user"}
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                        Select one person for a DM, or multiple people for a group conversation.
                      </div>
                    )}
                  </fieldset>

                  {selectedRecipients.length > 1 ? (
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="group-name">
                        Group name
                      </label>
                      <Input
                        id="group-name"
                        value={groupName}
                        onChange={(event) => {
                          const nextGroupName = event.target.value;
                          setGroupName(nextGroupName);
                          updateComposeSearch({ composeGroup: nextGroupName || undefined });
                        }}
                        placeholder="Optional group name"
                      />
                    </div>
                  ) : null}

                  <div className="space-y-3">
                    <div className="text-sm font-medium">
                      {trimmedComposeQuery
                        ? `Results for "${trimmedComposeQuery}"`
                        : "Suggested profiles"}
                    </div>
                    <div
                      aria-busy={searchUsersFetching}
                      className="sr-only"
                      id={recipientSearchStatusId}
                      aria-live={searchUsersFetching ? undefined : "polite"}
                      role={searchUsersFetching ? undefined : "status"}
                    >
                      {searchUsersFetching
                        ? ""
                        : recipientAnnouncement ||
                          (searchUsersError
                            ? "Profile search failed"
                            : searchCandidates.length > 0
                              ? `${searchCandidates.length} profile results available`
                              : "No profiles found")}
                    </div>
                    <div className="rounded-lg border" id={recipientResultsId}>
                      {searchUsersFetching ? (
                        <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Searching profiles...
                        </div>
                      ) : searchUsersError ? (
                        <div className="space-y-3 p-6 text-sm text-muted-foreground" role="alert">
                          <p>
                            Profiles could not be loaded. Your recipients and group name are still
                            here.
                          </p>
                          <Button
                            onClick={() => void refetchSearchUsers()}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            Retry search
                          </Button>
                        </div>
                      ) : searchCandidates.length > 0 ? (
                        searchCandidates.map((candidate, index) => {
                          const isSelected = selectedRecipients.some(
                            (recipient) => recipient.id === candidate.id,
                          );
                          return (
                            <button
                              aria-pressed={isSelected}
                              key={candidate.id}
                              type="button"
                              disabled={isCreatingConversation}
                              onClick={() => toggleRecipient(candidate)}
                              className={cn(
                                "flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent",
                                index < searchCandidates.length - 1 && "border-b",
                                isSelected && "bg-accent",
                              )}
                            >
                              <Avatar className="h-10 w-10">
                                <AvatarImage
                                  src={candidate.avatar_url || ""}
                                  alt={candidate.username ?? "User"}
                                />
                                <AvatarFallback>
                                  {(candidate.username ?? "GP").slice(0, 2).toUpperCase()}
                                </AvatarFallback>
                              </Avatar>
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">
                                  @{candidate.username ?? "user"}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {candidate.is_public ? "Public profile" : "Private profile"}
                                </div>
                              </div>
                              <span className="rounded-md border px-2.5 py-1 text-xs font-medium">
                                {isSelected ? "Selected" : "Add"}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        <div className="p-6 text-sm text-muted-foreground">
                          No users match that search yet.
                        </div>
                      )}
                    </div>
                  </div>

                  {composeError ? (
                    <div className="text-sm text-destructive" role="alert">
                      {composeError}
                    </div>
                  ) : null}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      onClick={() => void handleCreateConversation()}
                      disabled={selectedRecipients.length === 0 || isCreatingConversation}
                    >
                      {isCreatingConversation ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="mr-2 h-4 w-4" />
                      )}
                      {selectedRecipients.length > 1 ? "Create conversation" : "Start conversation"}
                    </Button>
                  </div>
                </div>
              </ScrollArea>
            </div>
          ) : conversationsQuery.isError ? (
            <MessagesInboxErrorState onRetry={() => void conversationsQuery.refetch()} />
          ) : selectedId && selectedConversation ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center border-b p-4">
                <div className="flex items-center gap-3">
                  <Avatar>
                    <AvatarImage
                      src={selectedConversation.peer_profile?.avatar_url || ""}
                      alt={getConversationDisplayName(selectedConversation)}
                    />
                    <AvatarFallback>{getConversationInitials(selectedConversation)}</AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="font-semibold">
                      {getConversationDisplayName(selectedConversation)}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {selectedConversation.is_group
                        ? selectedConversation.group_name || "Group conversation"
                        : selectedConversation.peer_profile?.username
                          ? `@${selectedConversation.peer_profile.username}`
                          : "Direct message"}
                    </div>
                  </div>
                </div>
              </div>
              <ScrollArea className="min-h-0 flex-1 p-4">
                <div className="flex flex-col gap-4">
                  {messages.map((message) => {
                    const isMe = message.sender_id === user?.id;
                    return (
                      <div
                        key={message.id}
                        className={cn(
                          "flex min-w-0 w-fit max-w-[75%] flex-col gap-2 wrap-anywhere rounded-lg px-3 py-2 text-sm",
                          isMe ? "ml-auto bg-primary text-primary-foreground" : "bg-muted",
                        )}
                      >
                        {message.content}
                      </div>
                    );
                  })}
                  {messages.length === 0 ? (
                    <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                      No messages yet. Send one to start the conversation.
                    </div>
                  ) : null}
                </div>
              </ScrollArea>
              <div className="shrink-0 border-t p-4">
                <Form {...form}>
                  <form action={sendMessageAction.url} method="post" onSubmit={handleSend}>
                    <input {...contractEpochFormInputProps} />
                    <input type="hidden" name="conversation_id" value={selectedId ?? ""} />
                    <input
                      type="hidden"
                      name="redirectTo"
                      value={selectedId ? `/messages?conversationId=${selectedId}` : "/messages"}
                    />
                    <div className="flex items-center gap-2">
                      <FormField
                        control={form.control}
                        name="content"
                        render={({ field }) => (
                          <FormItem className="flex-1">
                            <FormControl>
                              <Input
                                {...field}
                                aria-label="Message"
                                disabled={sendMessageMutation.isPending}
                                placeholder="Type a message..."
                                onChange={(event) => {
                                  draftRevisionRef.current += 1;
                                  messageOperationRef.current = null;
                                  field.onChange(event);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && !event.shiftKey) {
                                    event.preventDefault();
                                    void handleSend();
                                  }
                                }}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <Button
                        aria-label="Send message"
                        size="icon"
                        type="submit"
                        disabled={
                          !selectedId ||
                          form.formState.isSubmitting ||
                          sendMessageMutation.isPending
                        }
                      >
                        <Send className="h-4 w-4" />
                      </Button>
                    </div>
                    {sendError ? (
                      <p className="mt-2 text-sm text-destructive" role="alert">
                        {sendError}. Your message is still in the field.
                      </p>
                    ) : null}
                  </form>
                </Form>
              </div>
            </div>
          ) : conversations.length === 0 ? (
            <MessagesEmptyState />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center text-muted-foreground">
              Select a conversation or start a new one.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

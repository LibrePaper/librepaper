---
title: "Architecture"
---

Alice sends Bob a draft of their paper. While he’s commenting on the introduction, she rewrites it. When his copy comes back, she has to work out which sentences he was referring to and which edits she’s already made.

LibrePaper is a writing app that lets coauthors work on the same paper, even if they prefer different editors or one of them loses their internet connection.

The design starts with a choice about what to share. A paper might end up as a PDF, but the authors need the text, figures and code that produced it. LibrePaper keeps those files together with the discussion about them.

## How can three editors change the same document?

Alice wants to see the paper as she writes, with headings, italics and equations. Bob likes to edit the plain text behind the page. How can they work together without converting the draft back and forth?

In **Visual**, Alice selects the word “difference” and clicks **Bold**. In **Source**, Bob sees `**difference**`. The pairs of asterisks are how Markdown, the text format they chose for this paper, marks a word for bold type.

Bob can also open that same file in [Neovim](../editors/neovim.html), a text editor that runs in a terminal. All three ways of writing use the same code to apply changes. That’s the *shared editing core* in the diagram.

![Three editors share the code that checks edits, groups changes for undo and keeps track of suggestions and comments.](../images/architecture-editing.svg)

The editing core checks that the words Alice selected are still there. If Bob’s revision has already replaced them, LibrePaper stops the formatting command before it can change the wrong words.

It also keeps track of what each edit means for review.

- **Undo.** Alice can switch to Source and undo her formatting. The two pairs of asterisks disappear together.
- **Suggestions.** Bob proposes replacing “a large difference” with “a difference of six points.” The draft shows his wording immediately. LibrePaper remembers both versions so Alice can accept the change or restore the original.
- **Comments.** Bob highlights the claim and asks, “Which figure shows this?” LibrePaper marks both ends of the passage. As Alice adds text above it, the markers move with the sentence.

## What is a LibrePaper document?

A paper can span dozens of files. If Alice renames the introduction from `intro.md` to `opening.md`, what happens to Bob’s question?

LibrePaper gives each text file a permanent identifier, or ID. Bob’s comment points to that ID and the passage he selected. Renaming the file changes only the name associated with the ID.

![File 7 keeps its text when renamed. The name figure.png points to an image through its fingerprint.](../images/architecture-document.svg)

Figures work differently. LibrePaper calculates a fingerprint from the contents of each image. If two files contain exactly the same image, both names can point to one stored copy.

Together, the text, file names, figure references, settings and review information make up the shared project. The server records changes as they arrive and periodically takes a snapshot so it can reopen a long project quickly.

## What happens when two people edit at once?

On the train home, Alice loses her connection. She keeps revising the first paragraph while Bob works on the second from his office. When she gets back online, whose draft should they keep?

LibrePaper can keep both edits because it records the changes each author makes. It uses a library called **Loro** to combine those changes across copies of the project.

![When Alice reconnects she receives Bob’s change to paragraph two and shares her change to paragraph one.](../images/architecture-sync.svg)

When Alice reconnects, her browser checks that she still has permission to edit. It catches up on Bob’s changes and sends hers to the server. Both authors now see the revised paragraphs.

**Saved where?** While Alice is offline, her edits may be saved only in that browser. If she opens the paper on another computer, those edits will be missing until her browser reconnects and the server stores them.

## Where does code run?

Alice finds the chart Bob asked about. She can read it in the paper without installing any statistics software. Reproducing it from the original data is a different job, and it matters which computer does it.

![The browser displays the preview, exchanges edits with the server and sends local jobs to the desktop app.](../images/architecture-execution.svg)

**Viewing the paper.** The browser turns the source files into a formatted preview. It displays the result in an isolated part of the page so scripts in the document cannot read LibrePaper’s sign-in credentials. Those scripts can still contact external sites.

**Rerunning the analysis.** If Bob made the chart in a [Quarto notebook](../notebooks/quarto.html), he can run its R or Python code in the desktop app using his own data and installed packages. Alice can see the results he shares.

**Sharing the draft.** The server checks permissions, stores the project and passes edits between coauthors. It never runs their analysis. The server operator can read drafts and comments, so authors should choose a host they trust.

"use client"

import type React from "react"
import Link from "next/link"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Code2,
  Upload,
  GitBranch,
  FolderPlus,
  ArrowRight,
  Layers,
  Loader2,
  FileText,
  AlertCircle,
  CheckCircle,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { ThemeToggle } from "@/components/theme-toggle"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Progress } from "@/components/ui/progress"

export default function GetStartedPage() {
  const [selectedOption, setSelectedOption] = useState<string>("upload")
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null)
  const [gitUrl, setGitUrl] = useState("")
  const [projectName, setProjectName] = useState("")
  const [projectDescription, setProjectDescription] = useState("")
  const router = useRouter()

  const [uploadedFiles, setUploadedFiles] = useState<Record<string, { content: string; language: string }>>({})
  const [isProcessingFiles, setIsProcessingFiles] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [processingStats, setProcessingStats] = useState({
    totalFiles: 0,
    processedFiles: 0,
    skippedFiles: 0,
    totalSize: 0,
    processedSize: 0,
  })

  const options = [
    {
      id: "upload",
      icon: <Upload className="h-4 w-4" />,
      title: "Upload Folder",
      description: "Import a directory from your computer",
    },
    {
      id: "template",
      icon: <Layers className="h-4 w-4" />,
      title: "Starter Stack",
      description: "Begin with a preset project stack",
    },
    {
      id: "git",
      icon: <GitBranch className="h-4 w-4" />,
      title: "Clone Git URL",
      description: "Initialize from a repository link",
    },
    {
      id: "blank",
      icon: <FolderPlus className="h-4 w-4" />,
      title: "Blank Workspace",
      description: "Start empty and add files manually",
    },
  ]

  const templates = [
    { name: "React App", description: "Modern React application with TypeScript" },
    { name: "Vue.js App", description: "Vue 3 application with Composition API" },
    { name: "Node.js API", description: "Express.js REST API with TypeScript" },
    { name: "Next.js App", description: "Full-stack React framework" },
    { name: "HTML/CSS/JS", description: "Simple web page with vanilla JavaScript" },
    { name: "Python Flask", description: "Flask web application" },
  ]

  const handleOptionSelect = (optionId: string) => {
    setSelectedOption(optionId)
    setUploadError(null)
    setUploadProgress(0)
    setProcessingStats({
      totalFiles: 0,
      processedFiles: 0,
      skippedFiles: 0,
      totalSize: 0,
      processedSize: 0,
    })
  }

  const handleProceed = () => {
    // Simulate project creation/setup
    setTimeout(() => {
      router.push("/ide")
    }, 1000)
  }

  // Enhanced compression with better algorithms
  const compressData = (data: string, filename: string): string => {
    try {
      // Don't compress already minified files
      if (filename.includes(".min.") || filename.includes("-min.")) {
        return data
      }

      let compressed = data

      // Preserve URLs before processing
      const urlPlaceholders: Record<string, string> = {}
      let urlCounter = 0
      
      // Find and temporarily replace URLs to protect them
      compressed = compressed.replace(/(["'])https?:\/\/[^\s"'<>]+\1/g, (match) => {
        const placeholder = `__URL_PLACEHOLDER_${urlCounter}__`
        urlPlaceholders[placeholder] = match
        urlCounter++
        return placeholder
      })

      // Remove comments but preserve important ones
      if (
        filename.endsWith(".js") ||
        filename.endsWith(".jsx") ||
        filename.endsWith(".ts") ||
        filename.endsWith(".tsx")
      ) {
        // Remove single-line comments (but keep JSDoc and important comments)
        compressed = compressed.replace(/\/\/(?!\s*@|\s*TODO|\s*FIXME|\s*NOTE|\s*HACK).*$/gm, "")
        // Remove block comments (but keep JSDoc)
        compressed = compressed.replace(/\/\*(?!\*[\s\S]*?\*\/)[\s\S]*?\*\//g, "")
      }

      if (filename.endsWith(".css") || filename.endsWith(".scss")) {
        // Remove CSS comments
        compressed = compressed.replace(/\/\*[\s\S]*?\*\//g, "")
      }

      // Normalize whitespace but preserve structure
      compressed = compressed
        .replace(/\r\n/g, "\n") // Normalize line endings
        .replace(/\t/g, "  ") // Convert tabs to spaces
        .replace(/[ ]+$/gm, "") // Remove trailing spaces
        .replace(/\n{3,}/g, "\n\n") // Limit consecutive empty lines
        .trim()

      // Restore URLs
      Object.entries(urlPlaceholders).forEach(([placeholder, url]) => {
        compressed = compressed.replace(placeholder, url)
      })

      return compressed
    } catch {
      return data
    }
  }

  // Advanced chunking system with IndexedDB fallback
  const storeProjectData = async (data: any): Promise<boolean> => {
    try {
      const jsonString = JSON.stringify(data)
      const totalSize = new Blob([jsonString]).size

      // Try sessionStorage first (fastest)
      if (totalSize < 4 * 1024 * 1024) {
        // 4MB limit for sessionStorage
        return storeInSessionStorage(data, "uploadedProject")
      }

      // Fallback to IndexedDB for larger projects
      return await storeInIndexedDB(data, "uploadedProject")
    } catch (error) {
      console.error("Failed to store project data:", error)
      return false
    }
  }

  const storeInSessionStorage = (data: any, keyPrefix: string): boolean => {
    try {
      const jsonString = JSON.stringify(data)
      const chunkSize = 1024 * 1024 // 1MB chunks
      const chunks = []

      for (let i = 0; i < jsonString.length; i += chunkSize) {
        chunks.push(jsonString.slice(i, i + chunkSize))
      }

      // Clear any existing chunks
      clearSessionStorageChunks(keyPrefix)

      // Store chunk count
      sessionStorage.setItem(`${keyPrefix}_chunks`, chunks.length.toString())
      sessionStorage.setItem(`${keyPrefix}_method`, "sessionStorage")

      // Store each chunk
      chunks.forEach((chunk, index) => {
        sessionStorage.setItem(`${keyPrefix}_chunk_${index}`, chunk)
      })

      return true
    } catch (error) {
      console.error("SessionStorage failed:", error)
      return false
    }
  }

  const storeInIndexedDB = (data: any, keyPrefix: string): Promise<boolean> => {
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open("ModernIDE", 1)

        request.onerror = () => {
          console.error("IndexedDB failed to open")
          resolve(false)
        }

        request.onupgradeneeded = (event) => {
          const db = (event.target as IDBOpenDBRequest).result
          if (!db.objectStoreNames.contains("projects")) {
            db.createObjectStore("projects", { keyPath: "id" })
          }
        }

        request.onsuccess = (event) => {
          const db = (event.target as IDBOpenDBRequest).result
          const transaction = db.transaction(["projects"], "readwrite")
          const store = transaction.objectStore("projects")

          // Clear any existing data
          store.delete(keyPrefix)

          // Store new data
          const storeRequest = store.put({
            id: keyPrefix,
            data: data,
            timestamp: Date.now(),
            method: "indexedDB",
          })

          storeRequest.onsuccess = () => {
            sessionStorage.setItem(`${keyPrefix}_method`, "indexedDB")
            resolve(true)
          }

          storeRequest.onerror = () => {
            console.error("IndexedDB store failed")
            resolve(false)
          }
        }
      } catch (error) {
        console.error("IndexedDB error:", error)
        resolve(false)
      }
    })
  }

  const clearSessionStorageChunks = (keyPrefix: string) => {
    try {
      const chunkCount = Number.parseInt(sessionStorage.getItem(`${keyPrefix}_chunks`) || "0")
      sessionStorage.removeItem(`${keyPrefix}_chunks`)
      sessionStorage.removeItem(`${keyPrefix}_method`)

      for (let i = 0; i < Math.max(chunkCount, 100); i++) {
        sessionStorage.removeItem(`${keyPrefix}_chunk_${i}`)
      }
    } catch (error) {
      console.error("Failed to clear session storage:", error)
    }
  }

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return "0 B"
    const k = 1024
    const sizes = ["B", "KB", "MB", "GB"]
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i]
  }

  // Function to normalize file paths - remove the root folder from paths
  const normalizeFilePath = (webkitRelativePath: string): string => {
    const pathParts = webkitRelativePath.split("/")

    // If there's only one part, it's a file at root level
    if (pathParts.length === 1) {
      return pathParts[0]
    }

    // Remove the first part (root folder name) and join the rest
    return pathParts.slice(1).join("/")
  }

  // Function to detect if we should skip the root folder level
  const shouldNormalizeRootFolder = (files: FileList): boolean => {
    if (files.length === 0) return false

    // Check if all files have the same root folder
    const firstFile = files[0]
    if (!firstFile.webkitRelativePath) return false

    const rootFolder = firstFile.webkitRelativePath.split("/")[0]

    // Check if all files start with the same root folder
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (!file.webkitRelativePath || !file.webkitRelativePath.startsWith(rootFolder + "/")) {
        return false
      }
    }

    return true
  }

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (!files || files.length === 0) return

    setIsProcessingFiles(true)
    setUploadError(null)
    setUploadProgress(0)

    try {
      const fileStructure: Record<string, { content: string; language: string }> = {}
      const totalFiles = files.length
      let totalSize = 0

      // Calculate total size
      for (let i = 0; i < files.length; i++) {
        totalSize += files[i].size
      }

      // Check if we should normalize the root folder
      const shouldNormalize = shouldNormalizeRootFolder(files)
      let rootFolderName = ""

      if (shouldNormalize && files[0].webkitRelativePath) {
        rootFolderName = files[0].webkitRelativePath.split("/")[0]
      }

      setProcessingStats({
        totalFiles,
        processedFiles: 0,
        skippedFiles: 0,
        totalSize,
        processedSize: 0,
      })

      let processedFiles = 0
      let skippedFiles = 0
      let processedSize = 0

      // Process all files without arbitrary limits
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        let relativePath = file.webkitRelativePath || file.name

        // Normalize the path by removing root folder if needed
        if (shouldNormalize && relativePath.includes("/")) {
          relativePath = normalizeFilePath(relativePath)
        }

        // Skip empty paths (shouldn't happen but safety check)
        if (!relativePath) {
          skippedFiles++
          processedSize += file.size
          continue
        }

        try {
          // Skip common build/cache directories
          if (shouldSkipFile(relativePath)) {
            skippedFiles++
            processedSize += file.size
            setProcessingStats((prev) => ({
              ...prev,
              skippedFiles,
              processedSize,
            }))
            setUploadProgress((processedSize / totalSize) * 100)
            continue
          }

          // Read file content
          const content = await readFileContent(file)

          // Compress content for text files
          const compressedContent = isTextFile(file.name) ? compressData(content, file.name) : content

          // Determine language
          const language = getLanguageFromPath(relativePath)

          fileStructure[relativePath] = {
            content: compressedContent,
            language,
          }

          processedFiles++
          processedSize += file.size

          setProcessingStats((prev) => ({
            ...prev,
            processedFiles,
            processedSize,
          }))

          setUploadProgress((processedSize / totalSize) * 100)

          // Update UI every 10 files for better performance
          if (processedFiles % 10 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 1))
          }
        } catch (error) {
          console.error(`Error reading file ${relativePath}:`, error)
          skippedFiles++
          processedSize += file.size
          setProcessingStats((prev) => ({
            ...prev,
            skippedFiles,
            processedSize,
          }))
        }
      }

      if (processedFiles === 0) {
        throw new Error("No files could be processed. Please check your project structure.")
      }

      setUploadedFiles(fileStructure)

      // Store project data with advanced storage system
      const stored = await storeProjectData(fileStructure)

      if (!stored) {
        throw new Error("Failed to store project data. Please try a smaller project or clear your browser storage.")
      }

      setIsProcessingFiles(false)
      setUploadProgress(100)

      // Show success message with root folder info
      if (shouldNormalize && rootFolderName) {
        console.log(`Uploaded contents of "${rootFolderName}" folder to root level`)
      }

      // Redirect to IDE with uploaded files
      setTimeout(() => {
        router.push("/ide?source=upload")
      }, 1500)
    } catch (error) {
      setIsProcessingFiles(false)
      setUploadError(error instanceof Error ? error.message : "Failed to process uploaded files")
      console.error("Upload error:", error)
    }
  }

  // Smart file filtering - skip common build/cache directories
  const shouldSkipFile = (path: string): boolean => {
    const skipPatterns = [
      /node_modules\//,
      /\.git\//,
      /\.next\//,
      /\.nuxt\//,
      /dist\//,
      /build\//,
      /coverage\//,
      /\.nyc_output\//,
      /\.cache\//,
      /\.temp\//,
      /\.tmp\//,
      /logs?\//,
      /\.log$/,
      /\.DS_Store$/,
      /Thumbs\.db$/,
      /\.env\.local$/,
      /\.env\.production$/,
    ]

    return skipPatterns.some((pattern) => pattern.test(path))
  }

  const isRasterImage = (filename: string): boolean => {
    const ext = filename.split(".").pop()?.toLowerCase() || ""
    return ["png", "jpg", "jpeg", "webp", "gif", "ico", "bmp", "avif"].includes(ext)
  }

  // Helper function to read file content
  const readFileContent = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()

      reader.onload = (e) => {
        const result = e.target?.result
        if (typeof result === "string") {
          resolve(result)
        } else {
          resolve(`// Binary file: ${file.name}\n// Size: ${formatFileSize(file.size)}\n// This file will be preserved in its original binary format`)
        }
      }

      reader.onerror = () => reject(new Error("Failed to read file"))

      if (isRasterImage(file.name)) {
        reader.readAsDataURL(file)
      } else {
        reader.readAsText(file)
      }
    })
  }

  // Helper function to determine if file is text-based
  const isTextFile = (filename: string): boolean => {
    const textExtensions = [
      "js",
      "jsx",
      "ts",
      "tsx",
      "json",
      "html",
      "css",
      "scss",
      "less",
      "sass",
      "md",
      "txt",
      "xml",
      "svg",
      "yml",
      "yaml",
      "toml",
      "ini",
      "env",
      "py",
      "java",
      "cpp",
      "c",
      "h",
      "hpp",
      "php",
      "rb",
      "go",
      "rs",
      "sh",
      "sql",
      "graphql",
      "vue",
      "svelte",
      "astro",
      "gitignore",
      "dockerfile",
      "makefile",
      "cmake",
      "gradle",
      "properties",
      "conf",
      "config",
      "lock",
      "sum",
      "mod",
      "editorconfig",
      "prettierrc",
      "eslintrc",
      "babelrc",
      "postcssrc",
      "stylelintrc",
      "browserslistrc",
    ]

    const binaryExtensions = [
      "ico",
      "png",
      "jpg",
      "jpeg",
      "gif",
      "webp",
      "bmp",
      "tiff",
      "pdf",
      "zip",
      "tar",
      "gz",
      "7z",
      "rar",
      "exe",
      "dll",
      "so",
      "dylib",
      "woff",
      "woff2",
      "ttf",
      "eot",
      "mp3",
      "mp4",
      "avi",
      "mov",
      "webm",
      "wav",
      "ogg",
    ]

    const extension = filename.split(".").pop()?.toLowerCase()
    const hasNoExtension = !filename.includes(".") && !filename.startsWith(".")
    const isConfigFile = /\.(config|rc)$/.test(filename.toLowerCase())
    const isBinaryFile = binaryExtensions.includes(extension || "")

    // Return true if it's a text file, false if it's a binary file
    return (textExtensions.includes(extension || "") || hasNoExtension || isConfigFile) && !isBinaryFile
  }

  // Helper function to get language from file path
  const getLanguageFromPath = (path: string): string => {
    const ext = path.split(".").pop()?.toLowerCase()
    const languageMap: Record<string, string> = {
      js: "javascript",
      jsx: "javascript",
      ts: "typescript",
      tsx: "typescript",
      json: "json",
      html: "html",
      css: "css",
      scss: "scss",
      sass: "scss",
      less: "less",
      md: "markdown",
      py: "python",
      java: "java",
      cpp: "cpp",
      c: "c",
      php: "php",
      rb: "ruby",
      go: "go",
      rs: "rust",
      xml: "xml",
      svg: "xml",
      png: "image",
      jpg: "image",
      jpeg: "image",
      webp: "image",
      gif: "image",
      ico: "image",
      bmp: "image",
      avif: "image",
      yml: "yaml",
      yaml: "yaml",
      sh: "shell",
      sql: "sql",
      graphql: "graphql",
      vue: "vue",
      svelte: "svelte",
    }

    return languageMap[ext || ""] || "typescript"
  }

  const activeOption = options.find((opt) => opt.id === selectedOption) || options[0]

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/90 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-sm">
              <span className="w-6 h-6 rounded-md bg-foreground text-background flex items-center justify-center">
                <Code2 className="h-3.5 w-3.5" />
              </span>
              <span>crux.ai</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-xs font-mono text-muted-foreground">new-workspace</span>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Button size="sm" className="h-8 text-xs px-3.5" onClick={() => router.push("/ide")}>
              Open IDE
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-10 md:py-14">
        <div className="mb-8">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight mb-2">Open a workspace</h1>
          <p className="text-sm text-muted-foreground">
            Import a local folder into browser storage or launch straight into the editor.
          </p>
        </div>

        <div className="grid md:grid-cols-[240px_1fr] border border-border/70 rounded-xl overflow-hidden bg-background">
          {/* Source Sidebar */}
          <nav className="border-b md:border-b-0 md:border-r border-border/60 bg-muted/20 p-2 flex md:flex-col gap-1 overflow-x-auto">
            {options.map((option) => {
              const active = selectedOption === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => handleOptionSelect(option.id)}
                  className={`flex items-start gap-2.5 text-left px-3 py-2.5 rounded-lg transition-colors shrink-0 md:shrink ${
                    active
                      ? "bg-background text-foreground border border-border/60 shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/40 border border-transparent"
                  }`}
                >
                  <span className="mt-0.5 shrink-0">{option.icon}</span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium leading-tight">{option.title}</div>
                    <div className="text-[11px] text-muted-foreground mt-0.5 hidden md:block">
                      {option.description}
                    </div>
                  </div>
                </button>
              )
            })}
          </nav>

          {/* Detail Pane */}
          <div className="p-6 md:p-8">
            <div className="pb-5 mb-6 border-b border-border/50">
              <h2 className="text-base font-medium">{activeOption.title}</h2>
              <p className="text-xs text-muted-foreground mt-1">{activeOption.description}</p>
            </div>

            {selectedOption === "upload" && (
              <div className="space-y-5">
                {uploadError && (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{uploadError}</AlertDescription>
                  </Alert>
                )}

                <div className="border border-dashed border-border rounded-lg p-8 text-center bg-muted/10">
                  <Upload className="h-6 w-6 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-sm font-medium mb-1">Select a local project directory</p>
                  <p className="text-xs text-muted-foreground mb-5">
                    Skips node_modules, .git, dist, and build directories automatically.
                  </p>
                  <input
                    type="file"
                    multiple
                    {...({ webkitdirectory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
                    onChange={handleFileUpload}
                    className="hidden"
                    id="folder-upload"
                    disabled={isProcessingFiles}
                  />
                  <label htmlFor="folder-upload">
                    <Button asChild size="sm" disabled={isProcessingFiles}>
                      <span className="cursor-pointer">
                        {isProcessingFiles ? (
                          <>
                            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                            Processing...
                          </>
                        ) : (
                          "Choose Folder"
                        )}
                      </span>
                    </Button>
                  </label>
                </div>

                {isProcessingFiles && (
                  <div className="space-y-2.5 border border-border/60 rounded-lg p-4">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span>Reading files</span>
                      <span>{Math.round(uploadProgress)}%</span>
                    </div>
                    <Progress value={uploadProgress} className="w-full h-1.5" />
                    <div className="flex flex-wrap gap-4 text-[11px] font-mono text-muted-foreground">
                      <span>
                        {processingStats.processedFiles}/{processingStats.totalFiles} files
                      </span>
                      <span>skipped: {processingStats.skippedFiles}</span>
                      <span>
                        {formatFileSize(processingStats.processedSize)} / {formatFileSize(processingStats.totalSize)}
                      </span>
                    </div>
                  </div>
                )}

                {Object.keys(uploadedFiles).length > 0 && !isProcessingFiles && (
                  <div className="border border-emerald-500/30 bg-emerald-500/5 rounded-lg p-4">
                    <div className="flex items-center gap-2 mb-1.5">
                      <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      <h4 className="text-sm font-medium">
                        {Object.keys(uploadedFiles).length} files ready — opening IDE
                      </h4>
                    </div>
                    <div className="text-xs font-mono text-muted-foreground mb-3">
                      {formatFileSize(processingStats.totalSize)} · {processingStats.processedFiles} kept ·{" "}
                      {processingStats.skippedFiles} skipped
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {Object.keys(uploadedFiles)
                        .slice(0, 10)
                        .map((path) => (
                          <div key={path} className="text-xs font-mono text-muted-foreground flex items-center gap-2">
                            <FileText className="h-3 w-3 shrink-0" />
                            <span className="truncate">{path}</span>
                          </div>
                        ))}
                      {Object.keys(uploadedFiles).length > 10 && (
                        <div className="text-xs font-mono text-muted-foreground">
                          +{Object.keys(uploadedFiles).length - 10} more files
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {selectedOption === "git" && (
              <div className="space-y-4 max-w-md">
                <div className="space-y-1.5">
                  <Label htmlFor="git-url" className="text-xs">
                    Repository URL
                  </Label>
                  <Input
                    id="git-url"
                    placeholder="https://github.com/username/repository.git"
                    value={gitUrl}
                    onChange={(e) => setGitUrl(e.target.value)}
                    className="h-9 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="project-name" className="text-xs">
                    Workspace Name
                  </Label>
                  <Input
                    id="project-name"
                    placeholder="my-project"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <Button size="sm" onClick={handleProceed}>
                  <GitBranch className="mr-2 h-3.5 w-3.5" />
                  Continue to IDE
                </Button>
              </div>
            )}

            {selectedOption === "template" && (
              <div className="space-y-4">
                <div className="border border-border/60 rounded-lg divide-y divide-border/50 overflow-hidden">
                  {templates.map((template) => {
                    const slug = template.name.toLowerCase().replace(/\s+/g, "-")
                    const isSelected = selectedTemplate === slug
                    return (
                      <button
                        key={template.name}
                        type="button"
                        className={`w-full flex items-center justify-between px-4 py-3 text-left transition-colors ${
                          isSelected ? "bg-muted/60" : "hover:bg-muted/30"
                        }`}
                        onClick={() => {
                          setSelectedTemplate(slug)
                          setProjectName(slug)
                        }}
                      >
                        <div>
                          <div className="text-sm font-medium">{template.name}</div>
                          <div className="text-xs text-muted-foreground">{template.description}</div>
                        </div>
                        <span className="text-xs font-mono text-muted-foreground">
                          {isSelected ? "selected" : "select"}
                        </span>
                      </button>
                    )
                  })}
                </div>
                <Button size="sm" onClick={handleProceed}>
                  Open in IDE
                  <ArrowRight className="ml-2 h-3.5 w-3.5" />
                </Button>
              </div>
            )}

            {selectedOption === "blank" && (
              <div className="space-y-4 max-w-md">
                <div className="space-y-1.5">
                  <Label htmlFor="blank-project-name" className="text-xs">
                    Project Name
                  </Label>
                  <Input
                    id="blank-project-name"
                    placeholder="untitled-project"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="project-description" className="text-xs">
                    Notes (Optional)
                  </Label>
                  <Textarea
                    id="project-description"
                    placeholder="What are you building?"
                    value={projectDescription}
                    onChange={(e) => setProjectDescription(e.target.value)}
                    className="text-sm min-h-[90px]"
                  />
                </div>
                <Button size="sm" onClick={handleProceed}>
                  <FolderPlus className="mr-2 h-3.5 w-3.5" />
                  Open Blank Workspace
                </Button>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}

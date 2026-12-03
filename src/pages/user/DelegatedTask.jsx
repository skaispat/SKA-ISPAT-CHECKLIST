import { useState, useEffect, useRef } from "react"
import { supabase } from "../../supabase"
import {
    Loader2,
    Search,
    Filter,
    CheckCircle2,
    X,
    Calendar as CalendarIcon,
    Upload,
    Eye,
    ChevronLeft,
    ChevronRight,
    ChevronsLeft,
    ChevronsRight,
    Share2,
    FileDown,
    Pencil,
    Check
} from "lucide-react"

import AdminLayout from "../../components/layout/AdminLayout"
import { parseImageUrls } from "../../utils/taskImages"
import { exportApprovalPdf, ExportCancelledError } from "../../utils/approvalPdfExport"

// Renders labelled image links for a comma-separated image column
const ImageLinks = ({ label, value, compact = false }) => {
    const urls = parseImageUrls(value)
    if (urls.length === 0) return null
    return (
        <div className={compact ? "flex flex-wrap items-center gap-1.5" : "flex flex-col items-center gap-1"}>
            <span className="text-[10px] font-bold uppercase tracking-wide text-gray-400">{label}</span>
            <div className="flex flex-wrap justify-center gap-1.5">
                {urls.map((url, i) => (
                    <a
                        key={url + i}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-bold text-[#991B1B] bg-red-50 px-2 py-1 rounded-full hover:bg-red-100 transition-colors"
                    >
                        <Eye className="h-3 w-3" /> {urls.length > 1 ? i + 1 : "View"}
                    </a>
                ))}
            </div>
        </div>
    )
}

export default function DelegatedTask() {
    const __d = new Date();
    const todayStr = `${__d.getFullYear()}-${String(__d.getMonth() + 1).padStart(2, '0')}-${String(__d.getDate()).padStart(2, '0')}`;
    const [tasks, setTasks] = useState([])
    const [loading, setLoading] = useState(true)
    const [searchTerm, setSearchTerm] = useState("")
    const [activeMainTab, setActiveMainTab] = useState("delegated") // "delegated" or "assigned"
    const [activeTab, setActiveTab] = useState("pending") // Secondary status tab
    const [currentUser, setCurrentUser] = useState({ username: "", fullName: "" })

    // Filter states
    const [filterName, setFilterName] = useState("")
    const [startDate, setStartDate] = useState("")
    const [endDate, setEndDate] = useState("")
    const [showMobileFilters, setShowMobileFilters] = useState(false)

    // Interaction states
    const [selectedTask, setSelectedTask] = useState(null)
    const [selectedRows, setSelectedRows] = useState(new Set())
    const [processingId, setProcessingId] = useState(null)

    // PDF Export (admin only)
    const isAdmin = sessionStorage.getItem("role") === "admin"
    const MAX_EXPORT_TASKS = 300
    const [exporting, setExporting] = useState(false)
    const [exportProgress, setExportProgress] = useState("")
    const exportCancelRef = useRef({ cancelled: false })

    // Stop any running export if the page unmounts
    useEffect(() => () => { exportCancelRef.current.cancelled = true }, [])

    // Rejection Modal State
    const [rejectModalOpen, setRejectModalOpen] = useState(false)
    const [selectedTaskToReject, setSelectedTaskToReject] = useState(null)
    const [rejectionReason, setRejectionReason] = useState("")

    // Inline Target Date Editing State
    const [editingTargetId, setEditingTargetId] = useState(null)
    const [editingTargetDate, setEditingTargetDate] = useState("")

    // Pagination
    const [currentPage, setCurrentPage] = useState(1)
    const itemsPerPage = 100
    const [visibleItemsInBuffer, setVisibleItemsInBuffer] = useState(25)
    const scrollContainerRef = useRef(null)

    useEffect(() => {
        setSelectedRows(new Set())
        setCurrentPage(1)
        setVisibleItemsInBuffer(25)
    }, [activeMainTab, activeTab, searchTerm, filterName, startDate, endDate])

    useEffect(() => {
        fetchTasks()
    }, [])

    const fetchTasks = async () => {
        try {
            setLoading(true)
            const username = sessionStorage.getItem("username")
            if (!username) throw new Error("User not authenticated")

            // 1. Get User Details
            const { data: userData, error: userError } = await supabase
                .from("users")
                .select("full_name")
                .eq("username", username)
                .single()

            if (userError) throw userError
            const fullName = userData.full_name
            setCurrentUser({ username, fullName })

            // 2. Fetch Tasks (One-time tasks for everyone, plus ALL tasks from Abhishek MD)
            const abhishekName = "Abhishek Agrawal (MD)"
            let query = supabase
                .from('master_tasks')
                .select('*')

            if (username !== 'admin') {
                // Fetch tasks where:
                // (freq == one-time AND (user is involved))
                // OR
                // (assigned by Abhishek MD)
                query = query.or(`and(freq.eq.one-time,or(name.eq."${fullName}",given_by_username.eq."${username}",given_by_username.eq."${fullName}")),given_by_username.eq."${abhishekName}"`)
            } else {
                // Admin sees all one-time tasks + all tasks from Abhishek MD
                query = query.or(`freq.eq.one-time,given_by_username.eq."${abhishekName}"`)
            }

            let { data: allData, error: tasksError } = await query.order('task_start_date', { ascending: false })

            if (tasksError) throw tasksError

            // Store with local status mapping
            setTasks(allData.map(t => ({ ...t, db_status: t.status })))
        } catch (error) {
            console.error("Error fetching tasks:", error)
        } finally {
            setLoading(false)
        }
    }

    const handleLocalUpdate = (taskId, updates) => {
        setTasks(prev => prev.map(t => t.task_id === taskId ? { ...t, ...updates } : t))
    }

    const handleApprove = async (task) => {
        try {
            setProcessingId(task.task_id)
            const { error } = await supabase
                .from("master_tasks")
                .update({ status: "Yes", admin_remark: "Approved" })
                .eq("task_id", task.task_id)

            if (error) throw error

            // Update local state
            setTasks(prev => prev.map(t =>
                t.task_id === task.task_id ? { ...t, db_status: "Yes", status: "Yes", admin_remark: "Approved" } : t
            ))
        } catch (error) {
            console.error("Error approving task:", error)
            alert("Failed to approve task. Please try again.")
        } finally {
            setProcessingId(null)
        }
    }

    const openRejectModal = (task) => {
        setSelectedTaskToReject(task)
        setRejectionReason("")
        setRejectModalOpen(true)
    }

    const handleRejectConfirm = async () => {
        if (!selectedTaskToReject) return
        if (!rejectionReason.trim()) {
            alert("Please provide a reason for correction.")
            return
        }

        try {
            setProcessingId(selectedTaskToReject.task_id)
            const { error } = await supabase
                .from("master_tasks")
                .update({
                    status: "pending",
                    admin_remark: rejectionReason
                })
                .eq("task_id", selectedTaskToReject.task_id)

            if (error) throw error

            setTasks(prev => prev.map(t =>
                t.task_id === selectedTaskToReject.task_id
                    ? { ...t, db_status: "pending", status: "pending", admin_remark: rejectionReason }
                    : t
            ))
            setRejectModalOpen(false)
            setSelectedTaskToReject(null)
        } catch (error) {
            console.error("Error rejecting task:", error)
            alert("Failed to submit correction request. Please try again.")
        } finally {
            setProcessingId(null)
        }
    }

    const canEditTargetDate = (task) => {
        if (task.freq !== "one-time" || task.db_status === "Yes") return false
        if (currentUser.username === "admin") return true
        return task.given_by_username === currentUser.username || task.given_by_username === currentUser.fullName
    }

    const handleStartEditTargetDate = (task) => {
        setEditingTargetId(task.task_id)
        setEditingTargetDate(task.target_date ? task.target_date.substring(0, 10) : "")
    }

    const handleSaveTargetDate = async (task) => {
        const nextTargetDate = editingTargetDate || null
        const startStr = task.task_start_date ? task.task_start_date.substring(0, 10) : null
        if (nextTargetDate && startStr && nextTargetDate < startStr) {
            alert("Target date cannot be before start date.")
            return
        }

        try {
            setProcessingId(task.task_id)
            const { error } = await supabase
                .from("master_tasks")
                .update({ target_date: nextTargetDate })
                .eq("task_id", task.task_id)

            if (error) throw error

            setTasks(prev => prev.map(t =>
                t.task_id === task.task_id ? { ...t, target_date: nextTargetDate } : t
            ))
            setEditingTargetId(null)
            setEditingTargetDate("")
        } catch (error) {
            console.error("Error updating target date:", error)
            alert("Failed to update target date. Please try again.")
        } finally {
            setProcessingId(null)
        }
    }

    const getEffectiveDueDateStr = (task) => (task.target_date || task.task_start_date)?.substring(0, 10) || null

    // Does a task match the current tabs/search/name filter, within the given due-date range?
    const taskMatchesView = (task, rangeStart, rangeEnd) => {
        const matchesSearch = Object.values(task).some(val =>
            String(val).toLowerCase().includes(searchTerm.toLowerCase())
        )

        const taskDateStr = task.task_start_date ? task.task_start_date.substring(0, 10) : null
        const effectiveDueStr = getEffectiveDueDateStr(task)
        const isCompletedOnly = task.db_status === 'Yes'
        const isNotCompleted = task.db_status !== 'Yes'

        let matchesTab = false

        // 1. First filter by Main Assignment Tab
        let matchesMainTab = false
        if (activeMainTab === 'delegated') {
            // "Delegated Tasks" tab: tasks where current user is the assigner (given_by_username)
            // UNLESS user is 'admin', then show all one-time tasks in Delegated tab
            if (currentUser.username === 'admin') {
                matchesMainTab = true
            } else {
                matchesMainTab = task.given_by_username === currentUser.username || task.given_by_username === currentUser.fullName
            }
        } else if (activeMainTab === 'assigned') {
            // "Assigned Work" tab: tasks where current user is the assignee (name)
            matchesMainTab = task.name === currentUser.fullName
        }

        if (!matchesMainTab) return false

        // 2. Secondary Status Tab Logic
        if (activeTab === 'completed') {
            matchesTab = isCompletedOnly
        } else if (activeTab === 'pending') {
            // Pending tab: Show all tasks that are not yet marked as 'Yes'
            // SPECIAL RULE: If assigned by Abhishek MD, only show TODAY's pending tasks (or tasks within their target window)
            const isFromMD = task.given_by_username === 'Abhishek Agrawal (MD)'
            if (isFromMD) {
                const targetStr = task.target_date ? task.target_date.substring(0, 10) : null
                const isDueWindow = targetStr
                    ? (!taskDateStr || taskDateStr <= todayStr) && targetStr >= todayStr
                    : taskDateStr === todayStr
                matchesTab = (isNotCompleted || task.db_status === 'pending_approval') && isDueWindow
            } else {
                matchesTab = isNotCompleted || task.db_status === 'pending_approval'
            }
        } else if (activeTab === 'overdue') {
            // Overdue tab: tasks that are NOT completed AND NOT pending_approval AND are past due (target_date if set, else task_start_date)
            matchesTab = isNotCompleted && task.db_status !== 'pending_approval' && effectiveDueStr && effectiveDueStr < todayStr
        }

        let matchesFilters = true
        if (filterName && !task.name?.toLowerCase().includes(filterName.toLowerCase()) && !task.given_by_username?.toLowerCase().includes(filterName.toLowerCase())) {
            matchesFilters = false
        }
        if (rangeStart && (!task.task_start_date || task.task_start_date.substring(0, 10) < rangeStart)) {
            matchesFilters = false
        }
        if (rangeEnd && (!task.task_start_date || task.task_start_date.substring(0, 10) > rangeEnd)) {
            matchesFilters = false
        }

        return matchesSearch && matchesTab && matchesFilters
    }

    const filteredTasks = tasks.filter(task => taskMatchesView(task, startDate, endDate))

    const getTaskStatusLabel = (task) => {
        if (task.db_status === 'Yes') return 'Completed'
        if (task.db_status === 'pending_approval') return 'Pending Approval'
        const dStr = getEffectiveDueDateStr(task)
        if (dStr && dStr < todayStr) return 'Overdue'
        return 'Pending'
    }

    const exportTabLabel = `${activeMainTab === 'delegated' ? 'Delegated Tasks' : 'Assigned Work'} - ${activeTab.charAt(0).toUpperCase() + activeTab.slice(1)}`

    // Export exactly the rows visible with the current tabs, search and date filters (all pages)
    const handleExportPdf = async () => {
        if (exporting) return
        const rows = [...filteredTasks]
        if (rows.length === 0) {
            alert("No tasks to export. Adjust the filters and try again.")
            return
        }
        if (rows.length > MAX_EXPORT_TASKS) {
            alert(`There are ${rows.length} tasks in this view. Please narrow the date range to ${MAX_EXPORT_TASKS} tasks or fewer before exporting.`)
            return
        }

        const token = { cancelled: false }
        exportCancelRef.current = token
        const isCancelled = () => token.cancelled

        const fmt = (d) => d.split("-").reverse().join("/")
        const rangeText = startDate || endDate
            ? `${startDate ? fmt(startDate) : "Beginning"} to ${endDate ? fmt(endDate) : "Today onwards"}`
            : "All dates"

        setExporting(true)
        setExportProgress("Preparing…")
        try {
            const result = await exportApprovalPdf({
                tasks: rows,
                title: "Delegated Tasks Report",
                meta: [
                    ["View", exportTabLabel],
                    ["Due date range", rangeText],
                    ...(searchTerm ? [["Search", searchTerm]] : []),
                    ...(filterName ? [["Name", filterName]] : []),
                    ["Total tasks", String(rows.length)]
                ],
                fileName: `delegated-tasks_${activeMainTab}_${activeTab}_${startDate || "all"}_to_${endDate || "all"}.pdf`,
                getStatus: getTaskStatusLabel,
                startDateLabel: "Due Date",
                includeTargetDate: true,
                isCancelled,
                onProgress: (stage, done, total) => {
                    if (!isCancelled()) setExportProgress(total ? `${done}/${total}` : "Preparing…")
                }
            })
            if (!isCancelled() && result?.failedImages > 0) {
                alert(`PDF downloaded, but ${result.failedImages} image(s) could not be loaded and are shown as placeholders.`)
            }
        } catch (err) {
            if (err instanceof ExportCancelledError || isCancelled()) return
            console.error("PDF export failed:", err)
            alert(`Export failed: ${err?.message || "Unknown error"}`)
        } finally {
            if (exportCancelRef.current === token) {
                setExporting(false)
                setExportProgress("")
            }
        }
    }

    const indexOfLastItem = currentPage * itemsPerPage
    const indexOfFirstItem = indexOfLastItem - itemsPerPage
    const currentItems = filteredTasks.slice(indexOfFirstItem, indexOfLastItem).slice(0, visibleItemsInBuffer)
    const totalPages = Math.ceil(filteredTasks.length / itemsPerPage)

    // Calculate Stats for Tabs
    const isCompletedStatus = (t) => t.db_status === 'Yes';
    const isPendingStatus = (t) => {
        const isNotDone = t.db_status !== 'Yes' || t.db_status === 'pending_approval';
        if (t.given_by_username === 'Abhishek Agrawal (MD)') {
            const dStr = t.task_start_date ? t.task_start_date.substring(0, 10) : null;
            const targetStr = t.target_date ? t.target_date.substring(0, 10) : null;
            const isDueWindow = targetStr
                ? (!dStr || dStr <= todayStr) && targetStr >= todayStr
                : dStr === todayStr;
            return isNotDone && isDueWindow;
        }
        return isNotDone;
    };
    const isOverdueStatus = (t) => {
        const dStr = getEffectiveDueDateStr(t);
        return t.db_status !== 'Yes' && t.db_status !== 'pending_approval' && dStr && dStr < todayStr;
    };

    // Calculate Main Tab Totals (Using Total count of all tasks in that category)
    const delegatedTasksCount = tasks.filter(t =>
        currentUser.username === 'admin' ? true : (t.given_by_username === currentUser.username || t.given_by_username === currentUser.fullName)
    ).length
    const assignedWorkCount = tasks.filter(t => t.name === currentUser.fullName).length

    // Calculate Pending Counts for Main Tabs (To show in sidebar or highlights if needed)
    const delegatedPendingCount = tasks.filter(t =>
        (currentUser.username === 'admin' ? true : (t.given_by_username === currentUser.username || t.given_by_username === currentUser.fullName))
        && isPendingStatus(t)
    ).length
    const assignedPendingCount = tasks.filter(t => t.name === currentUser.fullName && isPendingStatus(t)).length

    // Calculate Sub-tab Counts for the currently active main category
    const currentViewTasks = tasks.filter(t => {
        if (activeMainTab === 'delegated') {
            return currentUser.username === 'admin' ? true : (t.given_by_username === currentUser.username || t.given_by_username === currentUser.fullName);
        }
        return t.name === currentUser.fullName;
    });

    const subTabStats = {
        pending: currentViewTasks.filter(isPendingStatus).length,
        overdue: currentViewTasks.filter(isOverdueStatus).length,
        completed: currentViewTasks.filter(isCompletedStatus).length
    };

    const handleScroll = (e) => {
        const { scrollTop, scrollHeight, clientHeight } = e.target
        if (scrollHeight - scrollTop <= clientHeight + 50) {
            if (visibleItemsInBuffer < itemsPerPage && visibleItemsInBuffer < (filteredTasks.length - indexOfFirstItem)) {
                setVisibleItemsInBuffer(prev => prev + 25)
            }
        }
    }

    const formatDate = (dateString) => {
        if (!dateString) return "-"
        const raw = String(dateString).trim()
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            const [year, month, day] = raw.split('-')
            return `${day}/${month}/${year}`
        }
        const d = new Date(dateString)
        if (isNaN(d.getTime())) return "-"
        const day = String(d.getDate()).padStart(2, '0')
        const month = String(d.getMonth() + 1).padStart(2, '0')
        const year = d.getFullYear()
        return `${day}/${month}/${year}`
    }

    return (
        <AdminLayout>
            <div className="space-y-4 animate-in fade-in duration-500">
                <div className="flex flex-col sm:flex-row gap-6 justify-between items-start sm:items-center pb-6">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-red-50 rounded-lg">
                            <Share2 className="h-6 w-6 text-[#991B1B]" />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold tracking-tight text-gray-900">Delegated Tasks</h1>
                            <p className="text-sm text-gray-500 mt-1">One-time tasks assigned to or by you.</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3 w-full sm:w-auto">
                        <div className="relative w-full sm:w-64 group">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 group-focus-within:text-[#991B1B] transition-colors" />
                            <input
                                type="text"
                                placeholder="Search tasks..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="w-full pl-9 pr-4 py-2 bg-gray-50 hover:bg-gray-100 focus:bg-white border-transparent focus:border-[#991B1B]/20 rounded-full text-sm transition-all focus:outline-none focus:ring-2 focus:ring-[#991B1B]/10"
                            />
                        </div>
                        {isAdmin && (
                            <button
                                type="button"
                                onClick={handleExportPdf}
                                disabled={exporting}
                                className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-[#991B1B] hover:bg-[#7f1d1d] rounded-full shadow-sm transition-colors disabled:opacity-70 disabled:cursor-wait"
                                title={`Export ${filteredTasks.length} visible task(s) to PDF`}
                            >
                                {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                                <span className="hidden sm:inline">{exporting ? `Exporting ${exportProgress}` : "Export PDF"}</span>
                            </button>
                        )}
                        <button
                            onClick={fetchTasks}
                            className="p-2 text-gray-400 hover:text-gray-900 transition-all hover:bg-gray-100 rounded-full"
                        >
                            <Loader2 className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                        </button>
                    </div>
                </div>

                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
                    <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
                        <div className="flex items-center gap-1 p-1 bg-[#FEF2F2]/50 border border-red-100 rounded-xl w-fit">
                            <button
                                onClick={() => setActiveMainTab("delegated")}
                                className={`flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition-all ${activeMainTab === "delegated"
                                    ? 'bg-[#991B1B] text-white shadow-md'
                                    : 'text-gray-500 hover:text-gray-900 hover:bg-white/50'
                                    }`}
                            >
                                <Share2 className="h-4 w-4" />
                                Delegated Tasks ({delegatedPendingCount})
                            </button>
                            <button
                                onClick={() => setActiveMainTab("assigned")}
                                className={`flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition-all ${activeMainTab === "assigned"
                                    ? 'bg-[#991B1B] text-white shadow-md'
                                    : 'text-gray-500 hover:text-gray-900 hover:bg-white/50'
                                    }`}
                            >
                                <CheckCircle2 className="h-4 w-4" />
                                Assigned Work ({assignedPendingCount})
                            </button>
                        </div>

                        <div className="flex items-center gap-1 p-1 bg-gray-100/80 border border-gray-200 rounded-xl w-fit">
                            {['pending', 'overdue', 'completed'].map((tab) => (
                                <button
                                    key={tab}
                                    onClick={() => setActiveTab(tab)}
                                    className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-all ${activeTab === tab
                                        ? 'bg-white text-[#991B1B] shadow-sm'
                                        : 'text-gray-500 hover:text-gray-900 hover:bg-gray-200/50'
                                        } capitalize`}
                                >
                                    {tab} ({subTabStats[tab] || 0})
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex items-end gap-3 shrink-0">
                        <div className="flex flex-col gap-1">
                            <label className="text-[10px] uppercase font-bold text-gray-400 tracking-wider ml-1">Start Date</label>
                            <input
                                type="date"
                                value={startDate}
                                onChange={(e) => setStartDate(e.target.value)}
                                className="h-9 px-3 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#991B1B]/10 transition-all font-medium"
                            />
                        </div>
                        <div className="flex flex-col gap-1">
                            <label className="text-[10px] uppercase font-bold text-gray-400 tracking-wider ml-1">End Date</label>
                            <input
                                type="date"
                                value={endDate}
                                min={startDate}
                                onChange={(e) => setEndDate(e.target.value)}
                                className="h-9 px-3 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#991B1B]/10 transition-all font-medium"
                            />
                        </div>
                    </div>
                </div>

                <div className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
                    <div
                        ref={scrollContainerRef}
                        onScroll={handleScroll}
                        className="max-h-[600px] overflow-y-auto"
                    >
                        {/* Desktop Table View */}
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-sm text-left border-collapse">
                                <thead>
                                    <tr className="bg-gray-50 text-[10px] uppercase tracking-wider text-gray-500 font-bold border-b border-gray-200">
                                        {activeMainTab === 'delegated' && activeTab === 'pending' && <th className="px-6 py-4 text-left">Actions</th>}
                                        <th className="px-6 py-4">Status</th>
                                        <th className="px-6 py-4">Frequency</th>
                                        <th className="px-6 py-4">Due Date</th>
                                        <th className="px-6 py-4">Target Date</th>
                                        <th className="px-6 py-4">Assignee</th>
                                        <th className="px-6 py-4">Assigned By</th>
                                        <th className="px-6 py-4 min-w-[300px]">Task Details</th>
                                        <th className="px-6 py-4 min-w-[200px]">User Remarks</th>
                                        <th className="px-6 py-4 min-w-[200px]">Admin Remarks</th>
                                        <th className="px-6 py-4 text-center">Images</th>
                                        <th className="px-6 py-4">Department</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {loading ? (
                                        <tr>
                                            <td colSpan={activeMainTab === 'delegated' && activeTab === 'pending' ? 12 : 11} className="px-6 py-10 text-center">
                                                <div className="flex items-center justify-center gap-2 text-gray-400">
                                                    <Loader2 className="h-4 w-4 animate-spin" />
                                                    Loading tasks...
                                                </div>
                                            </td>
                                        </tr>
                                    ) : currentItems.length === 0 ? (
                                        <tr>
                                            <td colSpan={activeMainTab === 'delegated' && activeTab === 'pending' ? 12 : 11} className="px-6 py-10 text-center text-gray-400">
                                                No tasks found in this category.
                                            </td>
                                        </tr>
                                    ) : (
                                        currentItems.map((task) => (
                                            <tr key={task.task_id} className="hover:bg-gray-50/50 transition-colors group">
                                                {activeMainTab === 'delegated' && activeTab === 'pending' && (
                                                    <td className="px-6 py-4 border-r border-gray-50">
                                                        {task.db_status === 'pending_approval' ? (
                                                            <div className="flex items-center gap-2">
                                                                <button
                                                                    onClick={() => handleApprove(task)}
                                                                    disabled={processingId === task.task_id}
                                                                    className="inline-flex items-center justify-center px-4 py-1.5 text-xs font-bold text-sky-700 bg-sky-50 border border-sky-200 hover:bg-sky-100 rounded-lg transition-all shadow-sm disabled:opacity-50 min-w-[80px]"
                                                                >
                                                                    {processingId === task.task_id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Approve"}
                                                                </button>
                                                                <button
                                                                    onClick={() => openRejectModal(task)}
                                                                    disabled={processingId === task.task_id}
                                                                    className="inline-flex items-center justify-center px-4 py-1.5 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-all shadow-sm disabled:opacity-50 min-w-[80px]"
                                                                >
                                                                    Correction
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 italic font-medium">Waiting Submit</span>
                                                        )}
                                                    </td>
                                                )}
                                                <td className="px-6 py-4">
                                                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${task.db_status === 'Yes' ? 'bg-green-100 text-green-700' :
                                                        task.db_status === 'pending_approval' ? 'bg-yellow-100 text-yellow-700' :
                                                            task.db_status === 'rejected' ? 'bg-red-100 text-red-700' :
                                                                'bg-blue-100 text-blue-700'
                                                        }`}>
                                                        {task.db_status === 'Yes' ? 'Completed' :
                                                            task.db_status === 'pending_approval' ? 'Review' :
                                                                task.db_status === 'rejected' ? 'Rejected' : 'Pending'}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className="text-[10px] font-bold uppercase text-gray-500 bg-gray-100 px-2 py-0.5 rounded-md border border-gray-200 whitespace-nowrap">
                                                        {task.freq}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4 text-gray-600 font-medium whitespace-nowrap">
                                                    {formatDate(task.task_start_date)}
                                                </td>
                                                <td className="px-6 py-4 text-gray-600 font-medium whitespace-nowrap">
                                                    {editingTargetId === task.task_id ? (
                                                        <div className="flex items-center gap-1.5">
                                                            <input
                                                                type="date"
                                                                value={editingTargetDate}
                                                                min={task.task_start_date ? task.task_start_date.substring(0, 10) : undefined}
                                                                onChange={(e) => setEditingTargetDate(e.target.value)}
                                                                className="h-8 px-2 text-xs bg-white border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-[#991B1B]"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleSaveTargetDate(task)}
                                                                disabled={processingId === task.task_id}
                                                                className="p-1 text-green-700 hover:bg-green-50 rounded"
                                                                title="Save target date"
                                                            >
                                                                <Check className="h-3.5 w-3.5" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => { setEditingTargetId(null); setEditingTargetDate("") }}
                                                                className="p-1 text-gray-400 hover:bg-gray-100 rounded"
                                                                title="Cancel"
                                                            >
                                                                <X className="h-3.5 w-3.5" />
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <div className="flex items-center gap-1.5">
                                                            <span>{formatDate(task.target_date)}</span>
                                                            {canEditTargetDate(task) && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleStartEditTargetDate(task)}
                                                                    className="p-1 text-gray-400 hover:text-[#991B1B] hover:bg-red-50 rounded transition-colors"
                                                                    title="Edit target date"
                                                                >
                                                                    <Pencil className="h-3 w-3" />
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="px-6 py-4">
                                                    <div className="text-sm font-semibold text-gray-900">{task.name}</div>
                                                    <div className="text-[10px] text-gray-400 font-medium">Assignee</div>
                                                </td>
                                                <td className="px-6 py-4">
                                                    <div className="text-sm text-gray-600">@{task.given_by_username}</div>
                                                    <div className="text-[10px] text-gray-400 font-medium">Assigner</div>
                                                </td>
                                                <td className="px-6 py-4">
                                                    <div className="text-sm font-bold text-gray-900 mb-1">{task.task_title}</div>
                                                    <p className="text-xs text-gray-500 whitespace-normal leading-relaxed">{task.task_description}</p>
                                                </td>
                                                <td className="px-6 py-4">
                                                    <p className="text-xs text-gray-600 whitespace-normal italic">{task.remarks || "-"}</p>
                                                </td>
                                                <td className="px-6 py-4">
                                                    <p className="text-xs text-amber-700 whitespace-normal italic font-medium">{task.admin_remark || "-"}</p>
                                                </td>
                                                <td className="px-6 py-4 text-center">
                                                    {parseImageUrls(task.before_image).length || parseImageUrls(task.uploaded_image).length ? (
                                                        <div className="flex flex-col items-center gap-2">
                                                            <ImageLinks label="Before" value={task.before_image} />
                                                            <ImageLinks label="Uploaded" value={task.uploaded_image} />
                                                        </div>
                                                    ) : <span className="text-gray-300">-</span>}
                                                </td>
                                                <td className="px-6 py-4">
                                                    <span className="text-xs font-medium text-gray-500 bg-gray-100 px-2 py-1 rounded">
                                                        {task.department}
                                                    </span>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>

                        {/* Mobile Card View */}
                        <div className="md:hidden">
                            {loading ? (
                                <div className="p-6 text-center text-gray-400 flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    Loading tasks...
                                </div>
                            ) : currentItems.length === 0 ? (
                                <div className="p-10 text-center text-gray-400">
                                    No tasks found in this category.
                                </div>
                            ) : (
                                <div className="p-3 space-y-4 bg-gray-50/50">
                                    {currentItems.map((task) => (
                                        <div key={task.task_id} className="bg-white p-4 space-y-4 rounded-2xl border border-gray-200 shadow-sm hover:shadow-md transition-all">
                                            {/* Mobile Actions (Now First) */}
                                            {activeMainTab === 'delegated' && activeTab === 'pending' && task.db_status === 'pending_approval' && (
                                                <div className="flex gap-2 pb-4 mb-2 border-b border-gray-100">
                                                    <button
                                                        onClick={() => handleApprove(task)}
                                                        disabled={processingId === task.task_id}
                                                        className="flex-1 py-2.5 bg-sky-50 border border-sky-200 text-sky-700 text-xs font-black rounded-xl shadow-sm disabled:opacity-50 flex items-center justify-center gap-2"
                                                    >
                                                        {processingId === task.task_id ? <Loader2 className="h-3 w-3 animate-spin" /> : "APPROVE"}
                                                    </button>
                                                    <button
                                                        onClick={() => openRejectModal(task)}
                                                        disabled={processingId === task.task_id}
                                                        className="flex-1 py-2.5 bg-amber-50 border border-amber-200 text-amber-700 text-xs font-black rounded-xl shadow-sm disabled:opacity-50"
                                                    >
                                                        CORRECTION
                                                    </button>
                                                </div>
                                            )}

                                            {/* Header: Status and Date */}
                                            <div className="flex items-center justify-between">
                                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${task.db_status === 'Yes' ? 'bg-green-100 text-green-700' :
                                                    task.db_status === 'pending_approval' ? 'bg-yellow-100 text-yellow-700' :
                                                        task.db_status === 'rejected' ? 'bg-red-100 text-red-700' :
                                                            'bg-blue-100 text-blue-700'
                                                    }`}>
                                                    {task.db_status === 'Yes' ? 'Completed' :
                                                        task.db_status === 'pending_approval' ? 'Review' :
                                                            task.db_status === 'rejected' ? 'Rejected' : 'Pending'}
                                                </span>
                                                <span className="inline-flex items-center px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-gray-100 text-gray-600 border border-gray-200 ml-2 whitespace-nowrap">
                                                    {task.freq}
                                                </span>
                                                <div className="flex flex-col items-end gap-0.5 text-xs font-bold text-gray-600">
                                                    <div className="flex items-center gap-1.5">
                                                        <CalendarIcon className="h-3.5 w-3.5 text-[#991B1B]" />
                                                        {formatDate(task.task_start_date)}
                                                    </div>
                                                    {editingTargetId === task.task_id ? (
                                                        <div className="flex items-center gap-1 mt-1">
                                                            <input
                                                                type="date"
                                                                value={editingTargetDate}
                                                                min={task.task_start_date ? task.task_start_date.substring(0, 10) : undefined}
                                                                onChange={(e) => setEditingTargetDate(e.target.value)}
                                                                className="h-7 px-1.5 text-[11px] bg-white border border-gray-300 rounded"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleSaveTargetDate(task)}
                                                                disabled={processingId === task.task_id}
                                                                className="p-1 text-green-700 bg-green-50 rounded"
                                                            >
                                                                <Check className="h-3 w-3" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => { setEditingTargetId(null); setEditingTargetDate("") }}
                                                                className="p-1 text-gray-500 bg-gray-100 rounded"
                                                            >
                                                                <X className="h-3 w-3" />
                                                            </button>
                                                        </div>
                                                    ) : (task.target_date || canEditTargetDate(task)) && (
                                                        <div className="flex items-center gap-1 text-[10px] font-semibold text-gray-500">
                                                            <span>Target: {formatDate(task.target_date)}</span>
                                                            {canEditTargetDate(task) && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleStartEditTargetDate(task)}
                                                                    className="p-0.5 text-gray-400 hover:text-[#991B1B]"
                                                                    title="Edit target date"
                                                                >
                                                                    <Pencil className="h-3 w-3" />
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Task Info: Title and Description */}
                                            <div className="space-y-1">
                                                <div className="text-sm font-black text-gray-900 leading-tight">
                                                    {task.task_title}
                                                </div>
                                                <p className="text-xs text-gray-500 whitespace-normal leading-relaxed">
                                                    {task.task_description}
                                                </p>
                                            </div>

                                            {/* Remarks (Mobile) */}
                                            {task.remarks && (
                                                <div className="p-3 bg-blue-50/50 rounded-xl border border-blue-100/50">
                                                    <div className="text-[10px] uppercase font-black text-blue-600 tracking-wider mb-1 flex items-center gap-1">
                                                        User Remark
                                                    </div>
                                                    <p className="text-xs text-blue-800 italic break-words">{task.remarks}</p>
                                                </div>
                                            )}

                                            {/* Admin Remarks (Mobile) */}
                                            {task.admin_remark && (
                                                <div className="p-3 bg-amber-50/50 rounded-xl border border-amber-100/50">
                                                    <div className="text-[10px] uppercase font-black text-amber-600 tracking-wider mb-1 flex items-center gap-1">
                                                        Admin Remark
                                                    </div>
                                                    <p className="text-xs text-amber-800 italic break-words">{task.admin_remark}</p>
                                                </div>
                                            )}

                                            {/* Parties: Assignee and Assigner */}
                                            <div className="grid grid-cols-2 gap-3 p-3 bg-gray-50/80 rounded-xl border border-gray-100">
                                                <div className="space-y-1">
                                                    <div className="flex items-center gap-1 text-[10px] uppercase font-black text-gray-400 tracking-wider">
                                                        <Share2 className="h-3 w-3" /> Given By
                                                    </div>
                                                    <div className="text-xs font-bold text-gray-900 break-words">@{task.given_by_username}</div>
                                                </div>
                                                <div className="space-y-1">
                                                    <div className="flex items-center gap-1 text-[10px] uppercase font-black text-gray-400 tracking-wider">
                                                        <CheckCircle2 className="h-3 w-3" /> Assign To
                                                    </div>
                                                    <div className="text-xs font-bold text-gray-900 break-words">{task.name}</div>
                                                </div>
                                            </div>

                                            {/* Footer: Department and Image Actions */}
                                            <div className="flex items-center justify-between">
                                                <span className="text-[10px] font-bold text-gray-500 bg-gray-100 py-1 px-2 rounded-lg">
                                                    {task.department}
                                                </span>
                                                <div className="flex flex-col items-end gap-1.5">
                                                    {parseImageUrls(task.before_image).length || parseImageUrls(task.uploaded_image).length ? (
                                                        <>
                                                            <ImageLinks label="Before" value={task.before_image} compact />
                                                            <ImageLinks label="Uploaded" value={task.uploaded_image} compact />
                                                        </>
                                                    ) : (
                                                        <span className="text-[10px] font-bold text-gray-400 uppercase">No Proof</span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>

                    {totalPages > 1 && (
                        <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between">
                            <div className="text-xs text-gray-500">
                                Showing <span className="font-bold text-gray-900">{indexOfFirstItem + 1}</span> to <span className="font-bold text-gray-900">{Math.min(indexOfLastItem, filteredTasks.length)}</span> of <span className="font-bold text-gray-900">{filteredTasks.length}</span> results
                            </div>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    disabled={currentPage === 1}
                                    className="p-2 border border-gray-200 rounded hover:bg-white disabled:opacity-30 transition-all"
                                >
                                    <ChevronLeft className="h-4 w-4" />
                                </button>
                                <button
                                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                    disabled={currentPage === totalPages}
                                    className="p-2 border border-gray-200 rounded hover:bg-white disabled:opacity-30 transition-all"
                                >
                                    <ChevronRight className="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Rejection/Correction Modal */}
            {rejectModalOpen && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
                        <div className="p-6 border-b border-gray-100 flex items-center justify-between">
                            <div>
                                <h3 className="font-bold text-xl text-gray-900">Need Correction</h3>
                                <p className="text-sm text-gray-500 mt-1">Specify what needs to be fixed.</p>
                            </div>
                            <button
                                onClick={() => setRejectModalOpen(false)}
                                className="p-2 hover:bg-gray-100 rounded-full text-gray-400 hover:text-gray-900 transition-colors"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        <div className="p-6 space-y-4">
                            <div>
                                <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">Correction Remarks</label>
                                <textarea
                                    value={rejectionReason}
                                    onChange={(e) => setRejectionReason(e.target.value)}
                                    placeholder="Describe the required changes..."
                                    rows={5}
                                    className="w-full text-sm rounded-xl border border-gray-200 p-4 focus:border-[#991B1B] focus:ring-1 focus:ring-[#991B1B] outline-none transition-all resize-none bg-gray-50/50"
                                    autoFocus
                                />
                            </div>

                            <div className="flex gap-3 pt-2">
                                <button
                                    onClick={() => setRejectModalOpen(false)}
                                    className="flex-1 py-3 bg-gray-100 text-gray-700 rounded-xl hover:bg-gray-200 font-bold text-sm transition-all"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={handleRejectConfirm}
                                    disabled={!rejectionReason.trim() || processingId === selectedTaskToReject?.task_id}
                                    className="flex-1 py-3 bg-[#991B1B] text-white rounded-xl hover:bg-[#7f1d1d] font-bold text-sm shadow-lg shadow-red-900/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
                                >
                                    {processingId === selectedTaskToReject?.task_id ? (
                                        <>
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                            Submitting...
                                        </>
                                    ) : 'Submit Request'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

        </AdminLayout>
    )
}

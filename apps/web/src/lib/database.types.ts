export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never;
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      graphql: {
        Args: {
          operationName?: string;
          query?: string;
          variables?: Json;
          extensions?: Json;
        };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  public: {
    Tables: {
      app_releases: {
        Row: {
          download_url: string;
          latest_version: string;
          minimum_version: string;
          notes: string | null;
          platform: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          download_url: string;
          latest_version: string;
          minimum_version: string;
          notes?: string | null;
          platform: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          download_url?: string;
          latest_version?: string;
          minimum_version?: string;
          notes?: string | null;
          platform?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'app_releases_updated_by_fkey';
            columns: ['updated_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      app_settings: {
        Row: {
          center_id: string;
          created_at: string;
          currency: string;
          fee_last_payment_day: number;
          fee_upcoming_notice_day: number;
          fiscal_year_mode: string;
          locale: string;
          net_label: string;
          reconcile_tolerance_poisha: number;
          timezone: string;
          updated_at: string;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          currency?: string;
          fee_last_payment_day?: number;
          fee_upcoming_notice_day?: number;
          fiscal_year_mode?: string;
          locale?: string;
          net_label?: string;
          reconcile_tolerance_poisha?: number;
          timezone?: string;
          updated_at?: string;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          currency?: string;
          fee_last_payment_day?: number;
          fee_upcoming_notice_day?: number;
          fiscal_year_mode?: string;
          locale?: string;
          net_label?: string;
          reconcile_tolerance_poisha?: number;
          timezone?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'app_settings_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: true;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      audit_log: {
        Row: {
          action: string;
          actor: string | null;
          after: Json | null;
          at: string;
          before: Json | null;
          center_id: string | null;
          id: number;
          target_id: string | null;
          target_table: string | null;
        };
        Insert: {
          action: string;
          actor?: string | null;
          after?: Json | null;
          at?: string;
          before?: Json | null;
          center_id?: string | null;
          id?: never;
          target_id?: string | null;
          target_table?: string | null;
        };
        Update: {
          action?: string;
          actor?: string | null;
          after?: Json | null;
          at?: string;
          before?: Json | null;
          center_id?: string | null;
          id?: never;
          target_id?: string | null;
          target_table?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'audit_log_actor_fkey';
            columns: ['actor'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'audit_log_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      center_counters: {
        Row: {
          center_id: string;
          next_entry_number: number;
          next_expense_number: number;
        };
        Insert: {
          center_id: string;
          next_entry_number?: number;
          next_expense_number?: number;
        };
        Update: {
          center_id?: string;
          next_entry_number?: number;
          next_expense_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'center_counters_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: true;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      centers: {
        Row: {
          address: string;
          bin_number: string | null;
          center_number: number;
          code: string;
          created_at: string;
          franchise_code: string | null;
          id: string;
          legal_entity_name: string;
          name: string;
          phone: string;
          retention_offset: unknown;
          status: string;
          suspended_at: string | null;
          trade_license_number: string | null;
          vat_circle: string | null;
        };
        Insert: {
          address: string;
          bin_number?: string | null;
          center_number?: never;
          code: string;
          created_at?: string;
          franchise_code?: string | null;
          id?: string;
          legal_entity_name: string;
          name: string;
          phone: string;
          retention_offset?: unknown;
          status?: string;
          suspended_at?: string | null;
          trade_license_number?: string | null;
          vat_circle?: string | null;
        };
        Update: {
          address?: string;
          bin_number?: string | null;
          center_number?: never;
          code?: string;
          created_at?: string;
          franchise_code?: string | null;
          id?: string;
          legal_entity_name?: string;
          name?: string;
          phone?: string;
          retention_offset?: unknown;
          status?: string;
          suspended_at?: string | null;
          trade_license_number?: string | null;
          vat_circle?: string | null;
        };
        Relationships: [];
      };
      communication_log: {
        Row: {
          center_id: string;
          channel: string;
          created_at: string;
          due_id: string | null;
          id: string;
          language: string | null;
          recipient: string;
          sent_at: string;
          sent_by: string;
          student_id: string;
        };
        Insert: {
          center_id: string;
          channel: string;
          created_at?: string;
          due_id?: string | null;
          id?: string;
          language?: string | null;
          recipient: string;
          sent_at?: string;
          sent_by: string;
          student_id: string;
        };
        Update: {
          center_id?: string;
          channel?: string;
          created_at?: string;
          due_id?: string | null;
          id?: string;
          language?: string | null;
          recipient?: string;
          sent_at?: string;
          sent_by?: string;
          student_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'communication_log_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'communication_log_sent_by_fkey';
            columns: ['sent_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_communication_log_due';
            columns: ['center_id', 'due_id'];
            isOneToOne: false;
            referencedRelation: 'fee_dues';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_communication_log_student';
            columns: ['center_id', 'student_id'];
            isOneToOne: false;
            referencedRelation: 'students';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      devices: {
        Row: {
          center_id: string;
          created_at: string;
          device_id: string;
          device_name: string | null;
          id: string;
          last_rate_version: number;
          last_rate_version_at: string;
          last_seen_at: string;
          revoked: boolean;
          user_id: string;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          device_id: string;
          device_name?: string | null;
          id?: string;
          last_rate_version?: number;
          last_rate_version_at?: string;
          last_seen_at?: string;
          revoked?: boolean;
          user_id: string;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          device_id?: string;
          device_name?: string | null;
          id?: string;
          last_rate_version?: number;
          last_rate_version_at?: string;
          last_seen_at?: string;
          revoked?: boolean;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'devices_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_devices_center_user';
            columns: ['center_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      entries: {
        Row: {
          business_charge_poisha: number;
          center_id: string;
          charge_poisha: number;
          client_created_at: string | null;
          commission_override_poisha: number | null;
          commission_override_reason: string | null;
          commission_poisha: number;
          created_at: string;
          created_by: string;
          customer_charge_poisha: number;
          customer_name: string;
          device_id: string | null;
          dup_txn_flag: boolean;
          entry_date: string;
          entry_number: number | null;
          fee_amount_override_reason: string | null;
          fee_head_id: string | null;
          gross_poisha: number;
          id: string;
          method_id: string;
          net_poisha: number;
          notes: string | null;
          original_entry_date: string | null;
          period_month: string | null;
          rate_profile_id: string;
          reassign_reason: string | null;
          server_seq: number;
          snapshot: Json;
          stale_rates: boolean;
          stale_review_status: string;
          stale_reviewed_at: string | null;
          stale_reviewed_by: string | null;
          status: Database['public']['Enums']['entry_status'];
          student_id: string | null;
          sub_description: string | null;
          sub_qty: number;
          superseded_at: string | null;
          supersedes_id: string | null;
          txn_ref: string | null;
          updated_at: string;
          vat_input_poisha: number | null;
          vat_override_poisha: number | null;
          vat_override_reason: string | null;
          vat_poisha: number;
          void_reason: string | null;
          void_request_reason: string | null;
          void_requested_at: string | null;
          void_requested_by: string | null;
          voided_at: string | null;
          voided_by: string | null;
        };
        Insert: {
          business_charge_poisha: number;
          center_id: string;
          charge_poisha: number;
          client_created_at?: string | null;
          commission_override_poisha?: number | null;
          commission_override_reason?: string | null;
          commission_poisha: number;
          created_at?: string;
          created_by: string;
          customer_charge_poisha: number;
          customer_name: string;
          device_id?: string | null;
          dup_txn_flag?: boolean;
          entry_date: string;
          entry_number?: number | null;
          fee_amount_override_reason?: string | null;
          fee_head_id?: string | null;
          gross_poisha: number;
          id: string;
          method_id: string;
          net_poisha: number;
          notes?: string | null;
          original_entry_date?: string | null;
          period_month?: string | null;
          rate_profile_id: string;
          reassign_reason?: string | null;
          server_seq: number;
          snapshot: Json;
          stale_rates?: boolean;
          stale_review_status?: string;
          stale_reviewed_at?: string | null;
          stale_reviewed_by?: string | null;
          status?: Database['public']['Enums']['entry_status'];
          student_id?: string | null;
          sub_description?: string | null;
          sub_qty?: number;
          superseded_at?: string | null;
          supersedes_id?: string | null;
          txn_ref?: string | null;
          updated_at?: string;
          vat_input_poisha?: number | null;
          vat_override_poisha?: number | null;
          vat_override_reason?: string | null;
          vat_poisha: number;
          void_reason?: string | null;
          void_request_reason?: string | null;
          void_requested_at?: string | null;
          void_requested_by?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
        };
        Update: {
          business_charge_poisha?: number;
          center_id?: string;
          charge_poisha?: number;
          client_created_at?: string | null;
          commission_override_poisha?: number | null;
          commission_override_reason?: string | null;
          commission_poisha?: number;
          created_at?: string;
          created_by?: string;
          customer_charge_poisha?: number;
          customer_name?: string;
          device_id?: string | null;
          dup_txn_flag?: boolean;
          entry_date?: string;
          entry_number?: number | null;
          fee_amount_override_reason?: string | null;
          fee_head_id?: string | null;
          gross_poisha?: number;
          id?: string;
          method_id?: string;
          net_poisha?: number;
          notes?: string | null;
          original_entry_date?: string | null;
          period_month?: string | null;
          rate_profile_id?: string;
          reassign_reason?: string | null;
          server_seq?: number;
          snapshot?: Json;
          stale_rates?: boolean;
          stale_review_status?: string;
          stale_reviewed_at?: string | null;
          stale_reviewed_by?: string | null;
          status?: Database['public']['Enums']['entry_status'];
          student_id?: string | null;
          sub_description?: string | null;
          sub_qty?: number;
          superseded_at?: string | null;
          supersedes_id?: string | null;
          txn_ref?: string | null;
          updated_at?: string;
          vat_input_poisha?: number | null;
          vat_override_poisha?: number | null;
          vat_override_reason?: string | null;
          vat_poisha?: number;
          void_reason?: string | null;
          void_request_reason?: string | null;
          void_requested_at?: string | null;
          void_requested_by?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'entries_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'entries_stale_reviewed_by_fkey';
            columns: ['stale_reviewed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'entries_void_requested_by_fkey';
            columns: ['void_requested_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'entries_voided_by_fkey';
            columns: ['voided_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_entries_creator';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_entries_fee_head';
            columns: ['center_id', 'fee_head_id'];
            isOneToOne: false;
            referencedRelation: 'fee_heads';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_entries_method';
            columns: ['center_id', 'method_id'];
            isOneToOne: false;
            referencedRelation: 'payment_methods';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_entries_rate_profile';
            columns: ['center_id', 'rate_profile_id'];
            isOneToOne: false;
            referencedRelation: 'rate_profiles';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_entries_student';
            columns: ['center_id', 'student_id'];
            isOneToOne: false;
            referencedRelation: 'students';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_entries_supersedes';
            columns: ['center_id', 'supersedes_id'];
            isOneToOne: false;
            referencedRelation: 'entries';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      entry_reconciliation_exceptions: {
        Row: {
          center_id: string;
          created_at: string;
          entry_id: string;
          id: string;
          month: string;
          payable_id: string;
          reason: string;
          reviewed_at: string;
          reviewed_by: string;
          status: string;
          updated_at: string;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          entry_id: string;
          id?: string;
          month: string;
          payable_id: string;
          reason: string;
          reviewed_at?: string;
          reviewed_by: string;
          status: string;
          updated_at?: string;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          entry_id?: string;
          id?: string;
          month?: string;
          payable_id?: string;
          reason?: string;
          reviewed_at?: string;
          reviewed_by?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'entry_reconciliation_exceptions_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'entry_reconciliation_exceptions_reviewed_by_fkey';
            columns: ['reviewed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_exceptions_entry';
            columns: ['center_id', 'entry_id'];
            isOneToOne: false;
            referencedRelation: 'entries';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_exceptions_payable';
            columns: ['center_id', 'payable_id'];
            isOneToOne: false;
            referencedRelation: 'payables';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      expense_entries: {
        Row: {
          amount_poisha: number;
          center_id: string;
          charge_bp: number;
          charge_poisha: number;
          created_at: string;
          created_by: string;
          entry_date: string;
          expense_head_id: string;
          expense_number: number;
          id: string;
          method_id: string;
          rate_profile_id: string;
          remark: string;
          status: Database['public']['Enums']['entry_status'];
          superseded_at: string | null;
          supersedes_id: string | null;
          total_outflow_poisha: number;
          txn_ref: string | null;
          updated_at: string;
          vat_poisha: number;
          void_reason: string | null;
          void_request_reason: string | null;
          void_requested_at: string | null;
          void_requested_by: string | null;
          voided_at: string | null;
          voided_by: string | null;
        };
        Insert: {
          amount_poisha: number;
          center_id: string;
          charge_bp?: number;
          charge_poisha: number;
          created_at?: string;
          created_by: string;
          entry_date: string;
          expense_head_id: string;
          expense_number: number;
          id: string;
          method_id: string;
          rate_profile_id: string;
          remark: string;
          status?: Database['public']['Enums']['entry_status'];
          superseded_at?: string | null;
          supersedes_id?: string | null;
          total_outflow_poisha: number;
          txn_ref?: string | null;
          updated_at?: string;
          vat_poisha?: number;
          void_reason?: string | null;
          void_request_reason?: string | null;
          void_requested_at?: string | null;
          void_requested_by?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
        };
        Update: {
          amount_poisha?: number;
          center_id?: string;
          charge_bp?: number;
          charge_poisha?: number;
          created_at?: string;
          created_by?: string;
          entry_date?: string;
          expense_head_id?: string;
          expense_number?: number;
          id?: string;
          method_id?: string;
          rate_profile_id?: string;
          remark?: string;
          status?: Database['public']['Enums']['entry_status'];
          superseded_at?: string | null;
          supersedes_id?: string | null;
          total_outflow_poisha?: number;
          txn_ref?: string | null;
          updated_at?: string;
          vat_poisha?: number;
          void_reason?: string | null;
          void_request_reason?: string | null;
          void_requested_at?: string | null;
          void_requested_by?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'expense_entries_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'expense_entries_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'expense_entries_void_requested_by_fkey';
            columns: ['void_requested_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'expense_entries_voided_by_fkey';
            columns: ['voided_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_expense_entries_creator';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_expense_entries_head';
            columns: ['center_id', 'expense_head_id'];
            isOneToOne: false;
            referencedRelation: 'expense_heads';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_expense_entries_method';
            columns: ['center_id', 'method_id'];
            isOneToOne: false;
            referencedRelation: 'payment_methods';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_expense_entries_rate_profile';
            columns: ['center_id', 'rate_profile_id'];
            isOneToOne: false;
            referencedRelation: 'rate_profiles';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_expense_entries_supersedes';
            columns: ['center_id', 'supersedes_id'];
            isOneToOne: false;
            referencedRelation: 'expense_entries';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      expense_heads: {
        Row: {
          active: boolean;
          center_id: string;
          code: string;
          created_at: string;
          id: string;
          name: string;
          sort_order: number;
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          center_id: string;
          code: string;
          created_at?: string;
          id?: string;
          name: string;
          sort_order?: number;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          center_id?: string;
          code?: string;
          created_at?: string;
          id?: string;
          name?: string;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'expense_heads_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      fee_dues: {
        Row: {
          amount_poisha: number;
          center_id: string;
          created_at: string;
          created_by: string;
          due_date: string;
          fee_head_id: string;
          id: string;
          is_one_time_half_month: boolean;
          last_payment_date: string;
          paid_at: string | null;
          paid_entry_id: string | null;
          period_month: string;
          status: string;
          student_id: string;
          upcoming_from: string;
          updated_at: string;
          waive_reason: string | null;
          waived_at: string | null;
          waived_by: string | null;
        };
        Insert: {
          amount_poisha: number;
          center_id: string;
          created_at?: string;
          created_by: string;
          due_date: string;
          fee_head_id: string;
          id?: string;
          is_one_time_half_month?: boolean;
          last_payment_date: string;
          paid_at?: string | null;
          paid_entry_id?: string | null;
          period_month: string;
          status?: string;
          student_id: string;
          upcoming_from: string;
          updated_at?: string;
          waive_reason?: string | null;
          waived_at?: string | null;
          waived_by?: string | null;
        };
        Update: {
          amount_poisha?: number;
          center_id?: string;
          created_at?: string;
          created_by?: string;
          due_date?: string;
          fee_head_id?: string;
          id?: string;
          is_one_time_half_month?: boolean;
          last_payment_date?: string;
          paid_at?: string | null;
          paid_entry_id?: string | null;
          period_month?: string;
          status?: string;
          student_id?: string;
          upcoming_from?: string;
          updated_at?: string;
          waive_reason?: string | null;
          waived_at?: string | null;
          waived_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fee_dues_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fee_dues_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fee_dues_waived_by_fkey';
            columns: ['waived_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_fee_dues_entry';
            columns: ['center_id', 'paid_entry_id'];
            isOneToOne: false;
            referencedRelation: 'entries';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_fee_dues_head';
            columns: ['center_id', 'fee_head_id'];
            isOneToOne: false;
            referencedRelation: 'fee_heads';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_fee_dues_student';
            columns: ['center_id', 'student_id'];
            isOneToOne: false;
            referencedRelation: 'students';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      fee_head_rates: {
        Row: {
          amount_poisha: number;
          center_id: string;
          commission_bp: number;
          fee_head_id: string;
          rate_profile_id: string;
          vat_bp: number;
          vat_mode: string;
          vat_poisha: number;
        };
        Insert: {
          amount_poisha: number;
          center_id: string;
          commission_bp?: number;
          fee_head_id: string;
          rate_profile_id: string;
          vat_bp?: number;
          vat_mode?: string;
          vat_poisha?: number;
        };
        Update: {
          amount_poisha?: number;
          center_id?: string;
          commission_bp?: number;
          fee_head_id?: string;
          rate_profile_id?: string;
          vat_bp?: number;
          vat_mode?: string;
          vat_poisha?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'fee_head_rates_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_fee_head_rates_head';
            columns: ['center_id', 'fee_head_id'];
            isOneToOne: false;
            referencedRelation: 'fee_heads';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_fee_head_rates_profile';
            columns: ['center_id', 'rate_profile_id'];
            isOneToOne: false;
            referencedRelation: 'rate_profiles';
            referencedColumns: ['center_id', 'id'];
          },
        ];
      };
      fee_heads: {
        Row: {
          active: boolean;
          center_id: string;
          code: string;
          created_at: string;
          id: string;
          kind: string;
          name: string;
          sort_order: number;
          subjects: number | null;
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          center_id: string;
          code: string;
          created_at?: string;
          id?: string;
          kind: string;
          name: string;
          sort_order?: number;
          subjects?: number | null;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          center_id?: string;
          code?: string;
          created_at?: string;
          id?: string;
          kind?: string;
          name?: string;
          sort_order?: number;
          subjects?: number | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fee_heads_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      franchisor_access_log: {
        Row: {
          at: string;
          center_id: string;
          filters: Json;
          franchisor_profile_id: string;
          id: string;
          report: string;
        };
        Insert: {
          at?: string;
          center_id: string;
          filters?: Json;
          franchisor_profile_id: string;
          id?: string;
          report: string;
        };
        Update: {
          at?: string;
          center_id?: string;
          filters?: Json;
          franchisor_profile_id?: string;
          id?: string;
          report?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'franchisor_access_log_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      franchisor_grants: {
        Row: {
          center_id: string;
          franchisor_profile_id: string;
          granted_at: string;
          granted_by: string;
          id: string;
          revoked_at: string | null;
        };
        Insert: {
          center_id: string;
          franchisor_profile_id: string;
          granted_at?: string;
          granted_by: string;
          id?: string;
          revoked_at?: string | null;
        };
        Update: {
          center_id?: string;
          franchisor_profile_id?: string;
          granted_at?: string;
          granted_by?: string;
          id?: string;
          revoked_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'franchisor_grants_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'franchisor_grants_franchisor_profile_id_fkey';
            columns: ['franchisor_profile_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      message_templates: {
        Row: {
          body: string;
          center_id: string;
          channel: string;
          created_at: string;
          id: string;
          language: string;
          subject: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          body: string;
          center_id: string;
          channel: string;
          created_at?: string;
          id?: string;
          language: string;
          subject?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          body?: string;
          center_id?: string;
          channel?: string;
          created_at?: string;
          id?: string;
          language?: string;
          subject?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'message_templates_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'message_templates_updated_by_fkey';
            columns: ['updated_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      method_rates: {
        Row: {
          center_id: string;
          charge_bp: number;
          method_id: string;
          rate_profile_id: string;
        };
        Insert: {
          center_id: string;
          charge_bp: number;
          method_id: string;
          rate_profile_id: string;
        };
        Update: {
          center_id?: string;
          charge_bp?: number;
          method_id?: string;
          rate_profile_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_method_rates_method';
            columns: ['center_id', 'method_id'];
            isOneToOne: false;
            referencedRelation: 'payment_methods';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_method_rates_profile';
            columns: ['center_id', 'rate_profile_id'];
            isOneToOne: false;
            referencedRelation: 'rate_profiles';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'method_rates_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      month_close_events: {
        Row: {
          action: string;
          actor: string;
          center_id: string;
          created_at: string;
          id: string;
          month: string;
          reason: string | null;
        };
        Insert: {
          action: string;
          actor: string;
          center_id: string;
          created_at?: string;
          id?: string;
          month: string;
          reason?: string | null;
        };
        Update: {
          action?: string;
          actor?: string;
          center_id?: string;
          created_at?: string;
          id?: string;
          month?: string;
          reason?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_month_close_events_close';
            columns: ['center_id', 'month'];
            isOneToOne: false;
            referencedRelation: 'month_closes';
            referencedColumns: ['center_id', 'month'];
          },
          {
            foreignKeyName: 'month_close_events_actor_fkey';
            columns: ['actor'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'month_close_events_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      month_closes: {
        Row: {
          center_id: string;
          closed_at: string | null;
          closed_by: string | null;
          created_at: string;
          month: string;
          reopen_reason: string | null;
          reopened_at: string | null;
          reopened_by: string | null;
          status: string;
          updated_at: string;
        };
        Insert: {
          center_id: string;
          closed_at?: string | null;
          closed_by?: string | null;
          created_at?: string;
          month: string;
          reopen_reason?: string | null;
          reopened_at?: string | null;
          reopened_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Update: {
          center_id?: string;
          closed_at?: string | null;
          closed_by?: string | null;
          created_at?: string;
          month?: string;
          reopen_reason?: string | null;
          reopened_at?: string | null;
          reopened_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'month_closes_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'month_closes_closed_by_fkey';
            columns: ['closed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'month_closes_reopened_by_fkey';
            columns: ['reopened_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      payables: {
        Row: {
          active: boolean;
          center_id: string;
          code: string;
          created_at: string;
          due_day: number;
          id: string;
          kind: string;
          method_id: string | null;
          name: string;
          remind_days_before: number;
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          center_id: string;
          code: string;
          created_at?: string;
          due_day: number;
          id?: string;
          kind: string;
          method_id?: string | null;
          name: string;
          remind_days_before?: number;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          center_id?: string;
          code?: string;
          created_at?: string;
          due_day?: number;
          id?: string;
          kind?: string;
          method_id?: string | null;
          name?: string;
          remind_days_before?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_payables_method';
            columns: ['center_id', 'method_id'];
            isOneToOne: false;
            referencedRelation: 'payment_methods';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'payables_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      payment_methods: {
        Row: {
          active: boolean;
          center_id: string;
          code: string;
          created_at: string;
          id: string;
          name: string;
          requires_txn_ref: boolean;
          sort_order: number;
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          center_id: string;
          code: string;
          created_at?: string;
          id?: string;
          name: string;
          requires_txn_ref?: boolean;
          sort_order?: number;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          center_id?: string;
          code?: string;
          created_at?: string;
          id?: string;
          name?: string;
          requires_txn_ref?: boolean;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'payment_methods_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          active: boolean;
          center_id: string | null;
          created_at: string;
          full_name: string;
          id: string;
          role: Database['public']['Enums']['user_role'];
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          center_id?: string | null;
          created_at?: string;
          full_name: string;
          id: string;
          role?: Database['public']['Enums']['user_role'];
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          center_id?: string | null;
          created_at?: string;
          full_name?: string;
          id?: string;
          role?: Database['public']['Enums']['user_role'];
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      rate_profiles: {
        Row: {
          center_id: string;
          charges_borne_by: string;
          commission_base: string;
          commission_bp: number;
          created_at: string;
          created_by: string | null;
          effective_from: string;
          id: string;
          note: string | null;
          published_at: string | null;
          status: string;
          vat_bp: number;
          vat_mode: string;
          version: number | null;
        };
        Insert: {
          center_id: string;
          charges_borne_by?: string;
          commission_base?: string;
          commission_bp?: number;
          created_at?: string;
          created_by?: string | null;
          effective_from: string;
          id?: string;
          note?: string | null;
          published_at?: string | null;
          status?: string;
          vat_bp?: number;
          vat_mode?: string;
          version?: number | null;
        };
        Update: {
          center_id?: string;
          charges_borne_by?: string;
          commission_base?: string;
          commission_bp?: number;
          created_at?: string;
          created_by?: string | null;
          effective_from?: string;
          id?: string;
          note?: string | null;
          published_at?: string | null;
          status?: string;
          vat_bp?: number;
          vat_mode?: string;
          version?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'rate_profiles_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'rate_profiles_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      roll_counters: {
        Row: {
          center_id: string;
          day: string;
          next_seq: number;
        };
        Insert: {
          center_id: string;
          day: string;
          next_seq?: number;
        };
        Update: {
          center_id?: string;
          day?: string;
          next_seq?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'roll_counters_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      settlement_payments: {
        Row: {
          amount_poisha: number;
          center_id: string;
          created_at: string;
          id: string;
          is_reversal: boolean;
          note: string | null;
          paid_on: string;
          receipt_storage_path: string | null;
          recorded_by: string | null;
          reference: string | null;
          reverses_payment_id: string | null;
          settlement_id: string;
          updated_at: string;
        };
        Insert: {
          amount_poisha: number;
          center_id: string;
          created_at?: string;
          id?: string;
          is_reversal?: boolean;
          note?: string | null;
          paid_on: string;
          receipt_storage_path?: string | null;
          recorded_by?: string | null;
          reference?: string | null;
          reverses_payment_id?: string | null;
          settlement_id: string;
          updated_at?: string;
        };
        Update: {
          amount_poisha?: number;
          center_id?: string;
          created_at?: string;
          id?: string;
          is_reversal?: boolean;
          note?: string | null;
          paid_on?: string;
          receipt_storage_path?: string | null;
          recorded_by?: string | null;
          reference?: string | null;
          reverses_payment_id?: string | null;
          settlement_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_settlement_payments_settlement';
            columns: ['center_id', 'settlement_id'];
            isOneToOne: false;
            referencedRelation: 'settlements';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'settlement_payments_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'settlement_payments_recorded_by_fkey';
            columns: ['recorded_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'settlement_payments_reverses_payment_id_fkey';
            columns: ['reverses_payment_id'];
            isOneToOne: false;
            referencedRelation: 'settlement_payments';
            referencedColumns: ['id'];
          },
        ];
      };
      settlements: {
        Row: {
          center_id: string;
          created_at: string;
          due_date: string | null;
          expected_poisha: number;
          id: string;
          month: string;
          note: string | null;
          overpayment_approved_amount_poisha: number | null;
          overpayment_approved_at: string | null;
          overpayment_approved_by: string | null;
          overpayment_reason: string | null;
          overpayment_review_status: string;
          paid_poisha: number;
          payable_id: string;
          status: string;
          updated_at: string;
          variance_poisha: number | null;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          due_date?: string | null;
          expected_poisha: number;
          id?: string;
          month: string;
          note?: string | null;
          overpayment_approved_amount_poisha?: number | null;
          overpayment_approved_at?: string | null;
          overpayment_approved_by?: string | null;
          overpayment_reason?: string | null;
          overpayment_review_status?: string;
          paid_poisha?: number;
          payable_id: string;
          status?: string;
          updated_at?: string;
          variance_poisha?: number | null;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          due_date?: string | null;
          expected_poisha?: number;
          id?: string;
          month?: string;
          note?: string | null;
          overpayment_approved_amount_poisha?: number | null;
          overpayment_approved_at?: string | null;
          overpayment_approved_by?: string | null;
          overpayment_reason?: string | null;
          overpayment_review_status?: string;
          paid_poisha?: number;
          payable_id?: string;
          status?: string;
          updated_at?: string;
          variance_poisha?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_settlements_payable';
            columns: ['center_id', 'payable_id'];
            isOneToOne: false;
            referencedRelation: 'payables';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'settlements_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'settlements_overpayment_approved_by_fkey';
            columns: ['overpayment_approved_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      statement_lines: {
        Row: {
          center_id: string;
          created_at: string;
          fee_poisha: number | null;
          gross_poisha: number | null;
          id: string;
          is_active_match: boolean;
          line_date: string | null;
          match_status: string;
          matched_entry_id: string | null;
          raw: Json | null;
          reference: string | null;
          review_note: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          statement_id: string;
          updated_at: string;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          fee_poisha?: number | null;
          gross_poisha?: number | null;
          id?: string;
          is_active_match?: boolean;
          line_date?: string | null;
          match_status?: string;
          matched_entry_id?: string | null;
          raw?: Json | null;
          reference?: string | null;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          statement_id: string;
          updated_at?: string;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          fee_poisha?: number | null;
          gross_poisha?: number | null;
          id?: string;
          is_active_match?: boolean;
          line_date?: string | null;
          match_status?: string;
          matched_entry_id?: string | null;
          raw?: Json | null;
          reference?: string | null;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          statement_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_statement_lines_entry';
            columns: ['center_id', 'matched_entry_id'];
            isOneToOne: false;
            referencedRelation: 'entries';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_statement_lines_statement';
            columns: ['center_id', 'statement_id'];
            isOneToOne: false;
            referencedRelation: 'statements';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'statement_lines_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'statement_lines_reviewed_by_fkey';
            columns: ['reviewed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      statement_payables: {
        Row: {
          center_id: string;
          month: string;
          payable_id: string;
          statement_id: string;
          status: string;
        };
        Insert: {
          center_id: string;
          month: string;
          payable_id: string;
          statement_id: string;
          status?: string;
        };
        Update: {
          center_id?: string;
          month?: string;
          payable_id?: string;
          statement_id?: string;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_statement_payables_payable';
            columns: ['center_id', 'payable_id'];
            isOneToOne: false;
            referencedRelation: 'payables';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'fk_statement_payables_statement';
            columns: ['center_id', 'statement_id', 'month'];
            isOneToOne: false;
            referencedRelation: 'statements';
            referencedColumns: ['center_id', 'id', 'month'];
          },
          {
            foreignKeyName: 'statement_payables_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      statements: {
        Row: {
          center_id: string;
          created_at: string;
          created_by: string | null;
          expected_poisha: number;
          file_sha256: string | null;
          file_storage_path: string | null;
          id: string;
          kind: string;
          month: string;
          note: string | null;
          reconciled_at: string | null;
          reconciled_by: string | null;
          source: string;
          statement_total_poisha: number;
          status: string;
          superseded_by: string | null;
          updated_at: string;
          variance_poisha: number | null;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          created_by?: string | null;
          expected_poisha: number;
          file_sha256?: string | null;
          file_storage_path?: string | null;
          id?: string;
          kind?: string;
          month: string;
          note?: string | null;
          reconciled_at?: string | null;
          reconciled_by?: string | null;
          source: string;
          statement_total_poisha: number;
          status?: string;
          superseded_by?: string | null;
          updated_at?: string;
          variance_poisha?: number | null;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          created_by?: string | null;
          expected_poisha?: number;
          file_sha256?: string | null;
          file_storage_path?: string | null;
          id?: string;
          kind?: string;
          month?: string;
          note?: string | null;
          reconciled_at?: string | null;
          reconciled_by?: string | null;
          source?: string;
          statement_total_poisha?: number;
          status?: string;
          superseded_by?: string | null;
          updated_at?: string;
          variance_poisha?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_statements_superseded_by';
            columns: ['center_id', 'superseded_by'];
            isOneToOne: false;
            referencedRelation: 'statements';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'statements_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'statements_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'statements_reconciled_by_fkey';
            columns: ['reconciled_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      students: {
        Row: {
          center_id: string;
          created_at: string;
          created_by: string;
          enrolled_on: string;
          guardian_address: string | null;
          guardian_email: string | null;
          guardian_name: string;
          guardian_phone_1: string;
          guardian_phone_2: string | null;
          guardian_whatsapp: string | null;
          id: string;
          name: string;
          photo_path: string | null;
          roll_no: string | null;
          status: string;
          tuition_fee_head_id: string | null;
          updated_at: string;
          withdrawn_at: string | null;
        };
        Insert: {
          center_id: string;
          created_at?: string;
          created_by: string;
          enrolled_on: string;
          guardian_address?: string | null;
          guardian_email?: string | null;
          guardian_name: string;
          guardian_phone_1: string;
          guardian_phone_2?: string | null;
          guardian_whatsapp?: string | null;
          id: string;
          name: string;
          photo_path?: string | null;
          roll_no?: string | null;
          status?: string;
          tuition_fee_head_id?: string | null;
          updated_at?: string;
          withdrawn_at?: string | null;
        };
        Update: {
          center_id?: string;
          created_at?: string;
          created_by?: string;
          enrolled_on?: string;
          guardian_address?: string | null;
          guardian_email?: string | null;
          guardian_name?: string;
          guardian_phone_1?: string;
          guardian_phone_2?: string | null;
          guardian_whatsapp?: string | null;
          id?: string;
          name?: string;
          photo_path?: string | null;
          roll_no?: string | null;
          status?: string;
          tuition_fee_head_id?: string | null;
          updated_at?: string;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fk_students_head';
            columns: ['center_id', 'tuition_fee_head_id'];
            isOneToOne: false;
            referencedRelation: 'fee_heads';
            referencedColumns: ['center_id', 'id'];
          },
          {
            foreignKeyName: 'students_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      sync_ops: {
        Row: {
          actor_id: string;
          center_id: string;
          client_created_at: string;
          created_at: string;
          device_id: string;
          entry_id: string | null;
          op_id: string;
          op_type: string;
          payload: Json;
          payload_hash: string;
          reason: string | null;
          resolution_status: string;
          result: string;
          supersedes_rejected_op_id: string | null;
        };
        Insert: {
          actor_id: string;
          center_id: string;
          client_created_at: string;
          created_at?: string;
          device_id: string;
          entry_id?: string | null;
          op_id: string;
          op_type: string;
          payload: Json;
          payload_hash: string;
          reason?: string | null;
          resolution_status?: string;
          result: string;
          supersedes_rejected_op_id?: string | null;
        };
        Update: {
          actor_id?: string;
          center_id?: string;
          client_created_at?: string;
          created_at?: string;
          device_id?: string;
          entry_id?: string | null;
          op_id?: string;
          op_type?: string;
          payload?: Json;
          payload_hash?: string;
          reason?: string | null;
          resolution_status?: string;
          result?: string;
          supersedes_rejected_op_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'sync_ops_actor_id_fkey';
            columns: ['actor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'sync_ops_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'sync_ops_supersedes_rejected_op_id_fkey';
            columns: ['supersedes_rejected_op_id'];
            isOneToOne: false;
            referencedRelation: 'sync_ops';
            referencedColumns: ['op_id'];
          },
        ];
      };
    };
    Views: {
      v_monthly_method_charges: {
        Row: {
          business_charge: number | null;
          center_id: string | null;
          code: string | null;
          customer_charge: number | null;
          entries: number | null;
          month: string | null;
          total_charge: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'entries_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      v_monthly_totals: {
        Row: {
          business_charge: number | null;
          center_id: string | null;
          commission: number | null;
          customer_charge: number | null;
          entries: number | null;
          gross: number | null;
          month: string | null;
          net: number | null;
          total_charge: number | null;
          total_sub_qty: number | null;
          vat: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'entries_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
      v_staff_personal_metrics: {
        Row: {
          center_id: string | null;
          created_by: string | null;
          entries_this_month: number | null;
          entries_today: number | null;
          gross_this_month: number | null;
          gross_today: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'entries_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fk_entries_creator';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      view_device_stale_rate_anomalies: {
        Row: {
          actor_id: string | null;
          center_id: string | null;
          device_id: string | null;
          latest_stale_op_at: string | null;
          stale_ops_last_hour: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'sync_ops_actor_id_fkey';
            columns: ['actor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'sync_ops_center_id_fkey';
            columns: ['center_id'];
            isOneToOne: false;
            referencedRelation: 'centers';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Functions: {
      accept_statement_line: {
        Args: {
          p_center_id: string;
          p_line_id: string;
          p_review_note: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      admin_invite_user: {
        Args: {
          p_center_id: string;
          p_email: string;
          p_role: Database['public']['Enums']['user_role'];
          p_full_name: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      admin_list_students: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_query?: string;
          p_limit?: number;
        };
        Returns: Json;
      };
      admin_manage_device: {
        Args: {
          p_center_id: string;
          p_device_id: string;
          p_action: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      admin_manage_expense_head: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_action: string;
          p_head_id?: string;
          p_code?: string;
          p_name?: string;
          p_sort_order?: number;
          p_active?: boolean;
        };
        Returns: Json;
      };
      admin_manage_fee_head: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_action: string;
          p_head_id: string;
          p_payload: Json;
        };
        Returns: Json;
      };
      admin_manage_franchisor: {
        Args: {
          p_actor_id: string;
          p_action: string;
          p_email: string;
          p_name: string;
          p_profile_id?: string;
        };
        Returns: Json;
      };
      admin_manage_franchisor_grant: {
        Args: {
          p_actor_id: string;
          p_franchisor_profile_id: string;
          p_center_id: string;
          p_action: string;
        };
        Returns: Json;
      };
      admin_manage_payable: {
        Args: {
          p_center_id: string;
          p_action: string;
          p_id: string;
          p_kind: string;
          p_method_id: string;
          p_code: string;
          p_name: string;
          p_due_day: number;
          p_remind_days_before: number;
          p_active: boolean;
          p_actor_id: string;
        };
        Returns: string;
      };
      admin_manage_payment_method: {
        Args: {
          p_center_id: string;
          p_action: string;
          p_id: string;
          p_code: string;
          p_name: string;
          p_sort_order: number;
          p_active: boolean;
          p_requires_txn_ref: boolean;
          p_actor_id: string;
        };
        Returns: string;
      };
      admin_manage_student: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_action: string;
          p_student_id: string;
          p_payload: Json;
        };
        Returns: Json;
      };
      admin_manage_user: {
        Args: {
          p_center_id: string;
          p_action: string;
          p_user_id: string;
          p_role: string;
          p_active: boolean;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      admin_review_stale_entry: {
        Args: {
          p_center_id: string;
          p_entry_id: string;
          p_action: string;
          p_actor_id: string;
          p_reason?: string;
        };
        Returns: Json;
      };
      admin_set_app_release: {
        Args: {
          p_platform: string;
          p_latest_version: string;
          p_minimum_version: string;
          p_download_url: string;
          p_notes: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      admin_update_settings: {
        Args: {
          p_center_id: string;
          p_settings: Json;
          p_actor_id: string;
          p_fiscal_year_mode?: string;
        };
        Returns: undefined;
      };
      approve_settlement_overpayment: {
        Args: {
          p_center_id: string;
          p_settlement_id: string;
          p_reason: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      calc_settlement_status: {
        Args: {
          p_expected: number;
          p_paid: number;
        };
        Returns: string;
      };
      close_month: {
        Args: {
          p_center_id: string;
          p_month: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      create_or_update_draft_rate_profile: {
        Args: {
          p_center_id: string;
          p_profile_id: string;
          p_effective_from: string;
          p_vat_mode: string;
          p_vat_bp: number;
          p_commission_base: string;
          p_commission_bp: number;
          p_method_rates: Json;
          p_actor_id: string;
          p_fee_head_rates?: Json;
        };
        Returns: string;
      };
      create_statement: {
        Args: {
          p_center_id: string;
          p_kind: string;
          p_month: string;
          p_source: string;
          p_file_storage_path: string;
          p_file_sha256: string;
          p_statement_total_poisha: number;
          p_payable_ids: string[];
          p_lines: Json;
          p_actor_id: string;
        };
        Returns: string;
      };
      fn_center_retention_offset: {
        Args: {
          p_center_id: string;
        };
        Returns: unknown;
      };
      fn_center_writable: {
        Args: {
          p_center_id: string;
        };
        Returns: boolean;
      };
      fn_center_write_block_reason: {
        Args: {
          p_center_id: string;
        };
        Returns: string;
      };
      fn_expense_entry_json: {
        Args: {
          p_row: unknown;
        };
        Returns: Json;
      };
      fn_expense_head_json: {
        Args: {
          p_row: unknown;
        };
        Returns: Json;
      };
      fn_franchisor_grant_check: {
        Args: {
          p_profile_id: string;
          p_center_id: string;
        };
        Returns: boolean;
      };
      fn_franchisor_log_access: {
        Args: {
          p_franchisor_profile_id: string;
          p_center_id: string;
          p_report: string;
          p_filters?: Json;
        };
        Returns: undefined;
      };
      fn_seed_commission_payable: {
        Args: {
          p_center_id: string;
        };
        Returns: undefined;
      };
      fn_seed_expense_heads: {
        Args: {
          p_center_id: string;
        };
        Returns: undefined;
      };
      fn_seed_fee_heads: {
        Args: {
          p_center_id: string;
        };
        Returns: undefined;
      };
      fn_seed_message_templates: {
        Args: {
          p_center_id: string;
        };
        Returns: undefined;
      };
      franchisor_center_detail: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_from_month: string;
          p_to_month: string;
        };
        Returns: Json;
      };
      franchisor_commission: {
        Args: {
          p_actor_id: string;
          p_from_month: string;
          p_to_month: string;
        };
        Returns: Json;
      };
      franchisor_revenue_by_center: {
        Args: {
          p_actor_id: string;
          p_from_month: string;
          p_to_month: string;
        };
        Returns: Json;
      };
      franchisor_student_history: {
        Args: {
          p_actor_id: string;
          p_center_id: string;
          p_from_month: string;
          p_to_month: string;
        };
        Returns: Json;
      };
      generate_monthly_settlements: {
        Args: {
          p_center_id: string;
          p_month: string;
        };
        Returns: undefined;
      };
      log_audit_event: {
        Args: {
          p_center_id: string;
          p_actor_id: string;
          p_event_name: string;
          p_target_table: string;
          p_target_id: string;
          p_old_values?: Json;
          p_new_values?: Json;
        };
        Returns: undefined;
      };
      maintenance_purge_entries: {
        Args: {
          p_center_id: string;
          p_entry_ids: string[];
          p_reason: string;
          p_actor?: string;
        };
        Returns: Json;
      };
      match_statement_line: {
        Args: {
          p_center_id: string;
          p_line_id: string;
          p_entry_id: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      mul_bp: {
        Args: {
          amount: number;
          bp: number;
        };
        Returns: number;
      };
      next_student_roll: {
        Args: {
          p_center_id: string;
          p_day: string;
        };
        Returns: string;
      };
      perform_statement_auto_match: {
        Args: {
          p_center_id: string;
          p_statement_id: string;
          p_month: string;
        };
        Returns: undefined;
      };
      publish_rate_profile: {
        Args: {
          p_center_id: string;
          p_profile_id: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      purge_expired_sync_ops: {
        Args: {
          p_center_id?: string;
        };
        Returns: number;
      };
      reconcile_statement: {
        Args: {
          p_center_id: string;
          p_statement_id: string;
          p_note: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      record_settlement_payment: {
        Args: {
          p_center_id: string;
          p_settlement_id: string;
          p_amount_poisha: number;
          p_paid_on: string;
          p_reference: string;
          p_receipt_path: string;
          p_note: string;
          p_is_reversal: boolean;
          p_reverses_id: string;
          p_actor_id: string;
        };
        Returns: string;
      };
      reopen_month: {
        Args: {
          p_center_id: string;
          p_month: string;
          p_reason: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      review_entry_reconciliation_exception: {
        Args: {
          p_center_id: string;
          p_entry_id: string;
          p_payable_id: string;
          p_action: string;
          p_reason: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      round_half_up: {
        Args: {
          num: number;
          div: number;
        };
        Returns: number;
      };
      rpc_clone_center_rates: {
        Args: {
          p_actor_id: string;
          p_target_center_id: string;
          p_source_center_id: string;
        };
        Returns: string;
      };
      rpc_create_center: {
        Args: {
          p_actor_id: string;
          p_code: string;
          p_name: string;
          p_legal_entity_name: string;
          p_bin_number: string;
          p_trade_license: string;
          p_address: string;
          p_phone: string;
          p_owner_email: string;
          p_owner_name: string;
          p_franchise_code?: string;
        };
        Returns: Json;
      };
      rpc_create_expense: {
        Args: {
          p_center_id: string;
          p_actor_id: string;
          p_id: string;
          p_expense_head_id: string;
          p_entry_date: string;
          p_amount_poisha: number;
          p_vat_poisha: number;
          p_method_id: string;
          p_remark: string;
          p_txn_ref?: string;
        };
        Returns: Json;
      };
      rpc_create_half_month_due: {
        Args: {
          p_center_id: string;
          p_student_id: string;
          p_fee_head_id: string;
          p_period_month: string;
          p_actor_id: string;
        };
        Returns: {
          amount_poisha: number;
          center_id: string;
          created_at: string;
          created_by: string;
          due_date: string;
          fee_head_id: string;
          id: string;
          is_one_time_half_month: boolean;
          last_payment_date: string;
          paid_at: string | null;
          paid_entry_id: string | null;
          period_month: string;
          status: string;
          student_id: string;
          upcoming_from: string;
          updated_at: string;
          waive_reason: string | null;
          waived_at: string | null;
          waived_by: string | null;
        };
      };
      rpc_generate_monthly_dues: {
        Args: {
          p_center_id: string;
          p_period_month: string;
          p_actor_id: string;
        };
        Returns: Json;
      };
      rpc_log_communication: {
        Args: {
          p_center_id: string;
          p_student_id: string;
          p_due_id: string;
          p_channel: string;
          p_language: string;
          p_actor_id: string;
        };
        Returns: {
          center_id: string;
          channel: string;
          created_at: string;
          due_id: string | null;
          id: string;
          language: string | null;
          recipient: string;
          sent_at: string;
          sent_by: string;
          student_id: string;
        };
      };
      rpc_push_sync_op: {
        Args: {
          p_center_id: string;
          p_device_id: string;
          p_caller_id: string;
          p_caller_role: Database['public']['Enums']['user_role'];
          p_ops: Json;
        };
        Returns: Json;
      };
      rpc_request_void_expense: {
        Args: {
          p_center_id: string;
          p_actor_id: string;
          p_expense_id: string;
          p_reason: string;
        };
        Returns: Json;
      };
      rpc_supersede_entry: {
        Args: {
          p_center_id: string;
          p_original_id: string;
          p_new_entry: Json;
          p_actor_id: string;
        };
        Returns: Json;
      };
      rpc_supersede_expense: {
        Args: {
          p_center_id: string;
          p_actor_id: string;
          p_original_expense_id: string;
          p_new_id: string;
          p_expense_head_id: string;
          p_entry_date: string;
          p_amount_poisha: number;
          p_vat_poisha: number;
          p_method_id: string;
          p_remark: string;
          p_txn_ref?: string;
        };
        Returns: Json;
      };
      rpc_upsert_message_template: {
        Args: {
          p_center_id: string;
          p_channel: string;
          p_language: string;
          p_subject: string;
          p_body: string;
          p_actor_id: string;
        };
        Returns: {
          body: string;
          center_id: string;
          channel: string;
          created_at: string;
          id: string;
          language: string;
          subject: string | null;
          updated_at: string;
          updated_by: string | null;
        };
      };
      rpc_void_expense: {
        Args: {
          p_center_id: string;
          p_actor_id: string;
          p_expense_id: string;
          p_reason: string;
        };
        Returns: Json;
      };
      rpc_waive_fee_due: {
        Args: {
          p_center_id: string;
          p_due_id: string;
          p_reason: string;
          p_actor_id: string;
        };
        Returns: {
          amount_poisha: number;
          center_id: string;
          created_at: string;
          created_by: string;
          due_date: string;
          fee_head_id: string;
          id: string;
          is_one_time_half_month: boolean;
          last_payment_date: string;
          paid_at: string | null;
          paid_entry_id: string | null;
          period_month: string;
          status: string;
          student_id: string;
          upcoming_from: string;
          updated_at: string;
          waive_reason: string | null;
          waived_at: string | null;
          waived_by: string | null;
        };
      };
      supersede_statement: {
        Args: {
          p_center_id: string;
          p_original_statement_id: string;
          p_file_storage_path: string;
          p_file_sha256: string;
          p_statement_total_poisha: number;
          p_note: string;
          p_lines: Json;
          p_actor_id: string;
        };
        Returns: string;
      };
      transfer_ownership: {
        Args: {
          p_center_id: string;
          p_new_owner_id: string;
          p_caller_id: string;
        };
        Returns: undefined;
      };
      unmatch_statement_line: {
        Args: {
          p_center_id: string;
          p_line_id: string;
          p_reason: string;
          p_actor_id: string;
        };
        Returns: undefined;
      };
      upsert_device_sync_state: {
        Args: {
          p_center_id: string;
          p_device_id: string;
          p_user_id: string;
          p_rate_version?: number;
        };
        Returns: undefined;
      };
    };
    Enums: {
      entry_status: 'active' | 'voided' | 'superseded';
      user_role: 'super_admin' | 'owner' | 'admin' | 'staff' | 'franchisor';
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  storage: {
    Tables: {
      buckets: {
        Row: {
          allowed_mime_types: string[] | null;
          avif_autodetection: boolean | null;
          created_at: string | null;
          file_size_limit: number | null;
          id: string;
          name: string;
          owner: string | null;
          owner_id: string | null;
          public: boolean | null;
          updated_at: string | null;
        };
        Insert: {
          allowed_mime_types?: string[] | null;
          avif_autodetection?: boolean | null;
          created_at?: string | null;
          file_size_limit?: number | null;
          id: string;
          name: string;
          owner?: string | null;
          owner_id?: string | null;
          public?: boolean | null;
          updated_at?: string | null;
        };
        Update: {
          allowed_mime_types?: string[] | null;
          avif_autodetection?: boolean | null;
          created_at?: string | null;
          file_size_limit?: number | null;
          id?: string;
          name?: string;
          owner?: string | null;
          owner_id?: string | null;
          public?: boolean | null;
          updated_at?: string | null;
        };
        Relationships: [];
      };
      migrations: {
        Row: {
          executed_at: string | null;
          hash: string;
          id: number;
          name: string;
        };
        Insert: {
          executed_at?: string | null;
          hash: string;
          id: number;
          name: string;
        };
        Update: {
          executed_at?: string | null;
          hash?: string;
          id?: number;
          name?: string;
        };
        Relationships: [];
      };
      objects: {
        Row: {
          bucket_id: string | null;
          created_at: string | null;
          id: string;
          last_accessed_at: string | null;
          metadata: Json | null;
          name: string | null;
          owner: string | null;
          owner_id: string | null;
          path_tokens: string[] | null;
          updated_at: string | null;
          user_metadata: Json | null;
          version: string | null;
        };
        Insert: {
          bucket_id?: string | null;
          created_at?: string | null;
          id?: string;
          last_accessed_at?: string | null;
          metadata?: Json | null;
          name?: string | null;
          owner?: string | null;
          owner_id?: string | null;
          path_tokens?: string[] | null;
          updated_at?: string | null;
          user_metadata?: Json | null;
          version?: string | null;
        };
        Update: {
          bucket_id?: string | null;
          created_at?: string | null;
          id?: string;
          last_accessed_at?: string | null;
          metadata?: Json | null;
          name?: string | null;
          owner?: string | null;
          owner_id?: string | null;
          path_tokens?: string[] | null;
          updated_at?: string | null;
          user_metadata?: Json | null;
          version?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'objects_bucketId_fkey';
            columns: ['bucket_id'];
            isOneToOne: false;
            referencedRelation: 'buckets';
            referencedColumns: ['id'];
          },
        ];
      };
      s3_multipart_uploads: {
        Row: {
          bucket_id: string;
          created_at: string;
          id: string;
          in_progress_size: number;
          key: string;
          owner_id: string | null;
          upload_signature: string;
          user_metadata: Json | null;
          version: string;
        };
        Insert: {
          bucket_id: string;
          created_at?: string;
          id: string;
          in_progress_size?: number;
          key: string;
          owner_id?: string | null;
          upload_signature: string;
          user_metadata?: Json | null;
          version: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          id?: string;
          in_progress_size?: number;
          key?: string;
          owner_id?: string | null;
          upload_signature?: string;
          user_metadata?: Json | null;
          version?: string;
        };
        Relationships: [
          {
            foreignKeyName: 's3_multipart_uploads_bucket_id_fkey';
            columns: ['bucket_id'];
            isOneToOne: false;
            referencedRelation: 'buckets';
            referencedColumns: ['id'];
          },
        ];
      };
      s3_multipart_uploads_parts: {
        Row: {
          bucket_id: string;
          created_at: string;
          etag: string;
          id: string;
          key: string;
          owner_id: string | null;
          part_number: number;
          size: number;
          upload_id: string;
          version: string;
        };
        Insert: {
          bucket_id: string;
          created_at?: string;
          etag: string;
          id?: string;
          key: string;
          owner_id?: string | null;
          part_number: number;
          size?: number;
          upload_id: string;
          version: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          etag?: string;
          id?: string;
          key?: string;
          owner_id?: string | null;
          part_number?: number;
          size?: number;
          upload_id?: string;
          version?: string;
        };
        Relationships: [
          {
            foreignKeyName: 's3_multipart_uploads_parts_bucket_id_fkey';
            columns: ['bucket_id'];
            isOneToOne: false;
            referencedRelation: 'buckets';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 's3_multipart_uploads_parts_upload_id_fkey';
            columns: ['upload_id'];
            isOneToOne: false;
            referencedRelation: 's3_multipart_uploads';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      can_insert_object: {
        Args: {
          bucketid: string;
          name: string;
          owner: string;
          metadata: Json;
        };
        Returns: undefined;
      };
      extension: {
        Args: {
          name: string;
        };
        Returns: string;
      };
      filename: {
        Args: {
          name: string;
        };
        Returns: string;
      };
      foldername: {
        Args: {
          name: string;
        };
        Returns: string[];
      };
      get_size_by_bucket: {
        Args: Record<PropertyKey, never>;
        Returns: {
          size: number;
          bucket_id: string;
        }[];
      };
      list_multipart_uploads_with_delimiter: {
        Args: {
          bucket_id: string;
          prefix_param: string;
          delimiter_param: string;
          max_keys?: number;
          next_key_token?: string;
          next_upload_token?: string;
        };
        Returns: {
          key: string;
          id: string;
          created_at: string;
        }[];
      };
      list_objects_with_delimiter: {
        Args: {
          bucket_id: string;
          prefix_param: string;
          delimiter_param: string;
          max_keys?: number;
          start_after?: string;
          next_token?: string;
        };
        Returns: {
          name: string;
          id: string;
          metadata: Json;
          updated_at: string;
        }[];
      };
      operation: {
        Args: Record<PropertyKey, never>;
        Returns: string;
      };
      search: {
        Args: {
          prefix: string;
          bucketname: string;
          limits?: number;
          levels?: number;
          offsets?: number;
          search?: string;
          sortcolumn?: string;
          sortorder?: string;
        };
        Returns: {
          name: string;
          id: string;
          updated_at: string;
          created_at: string;
          last_accessed_at: string;
          metadata: Json;
        }[];
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type PublicSchema = Database[Extract<keyof Database, 'public'>];

export type Tables<
  PublicTableNameOrOptions extends
    keyof (PublicSchema['Tables'] & PublicSchema['Views']) | { schema: keyof Database },
  TableName extends (PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof (Database[PublicTableNameOrOptions['schema']]['Tables'] &
        Database[PublicTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? (Database[PublicTableNameOrOptions['schema']]['Tables'] &
      Database[PublicTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : PublicTableNameOrOptions extends keyof (PublicSchema['Tables'] & PublicSchema['Views'])
    ? (PublicSchema['Tables'] & PublicSchema['Views'])[PublicTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  PublicTableNameOrOptions extends keyof PublicSchema['Tables'] | { schema: keyof Database },
  TableName extends (PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof Database[PublicTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? Database[PublicTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : PublicTableNameOrOptions extends keyof PublicSchema['Tables']
    ? PublicSchema['Tables'][PublicTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  PublicTableNameOrOptions extends keyof PublicSchema['Tables'] | { schema: keyof Database },
  TableName extends (PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof Database[PublicTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? Database[PublicTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : PublicTableNameOrOptions extends keyof PublicSchema['Tables']
    ? PublicSchema['Tables'][PublicTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  PublicEnumNameOrOptions extends keyof PublicSchema['Enums'] | { schema: keyof Database },
  EnumName extends (PublicEnumNameOrOptions extends { schema: keyof Database }
    ? keyof Database[PublicEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = PublicEnumNameOrOptions extends { schema: keyof Database }
  ? Database[PublicEnumNameOrOptions['schema']]['Enums'][EnumName]
  : PublicEnumNameOrOptions extends keyof PublicSchema['Enums']
    ? PublicSchema['Enums'][PublicEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof PublicSchema['CompositeTypes'] | { schema: keyof Database },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof Database;
  }
    ? keyof Database[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof Database }
  ? Database[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof PublicSchema['CompositeTypes']
    ? PublicSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;
